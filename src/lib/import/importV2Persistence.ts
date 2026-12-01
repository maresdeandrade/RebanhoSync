import { beginImportOwnership } from "./importOwnership";
import { db } from "@/lib/offline/db";
import { createGesture, getCreateGestureDiagnostic } from "@/lib/offline/ops";
import type { OperationInput } from "@/lib/offline/types";
import { normalizeAnimalIdentifier } from "./animaisCsv";
import {
  deterministicImportUuid,
  type ImportLineStatus,
  type ImportPersistItemResult,
  type ImportPersistResult,
  type ImportV2Preview,
} from "./importV2";

export type CreateImportGesture = (
  fazendaId: string,
  operations: OperationInput[],
  options?: {
    validateContext?: () => void;
    requiredOwnerUserId?: string;
    clientTxId?: string;
    clientOpIds?: readonly string[];
    enforceAnimalIdentificationUnique?: boolean;
    animalIdentificationKey?: (identification: string) => string;
  },
) => Promise<string>;

function toPersistedStatus(
  status: ImportLineStatus,
): ImportPersistItemResult["status"] {
  if (status === "valid") return "skipped";
  return status as ImportPersistItemResult["status"];
}

export async function persistImportV2Preview(
  preview: ImportV2Preview,
  options: { createGestureFn?: CreateImportGesture; validateContext?: () => void } = {},
): Promise<ImportPersistResult> {
  const owner = await beginImportOwnership();
  try {
  const createGestureFn = options.createGestureFn ?? createGesture;
  const validateContext = () => { owner.assertSync(); options.validateContext?.(); };
  validateContext();
  const items = preview.lineResults.map((line) => ({
    lineNumber: line.lineNumber,
    status: toPersistedStatus(line.status),
    ...(line.issues[0] ? { message: line.issues[0].message } : {}),
  }));
  const createdAt = new Date().toISOString();
  const localRows = new Map<number, import("@/lib/offline/db").LocalImportLine>();
  for (const line of preview.lineResults) {
    const identity = line.operation?.record.identificacao ?? line.operation?.record.nome ?? line.displayIdentity ?? line.identity ?? `Linha ${line.lineNumber}`;
    const existing = localRows.get(line.lineNumber);
    const message = line.issues.map((issue) => issue.message).join("; ");
    if (existing) {
      if (message) existing.message = [existing.message, message].filter(Boolean).join("; ");
      continue;
    }
    localRows.set(line.lineNumber, { fazenda_id: preview.fazendaId, import_id: preview.importId,
      entity: preview.entity, line_number: line.lineNumber, identity, created_at: createdAt,
      local_status: line.status === "rejected" ? "preview_error" : line.status === "conflict" ? "conflict" : "not_submitted",
      ...(message ? { message } : {}),
    });
  }
  const rows = [...localRows.values()];
  await db.transaction("rw", db.local_import_lines, db.local_ownership, async () => {
    await owner.assertTransactionOwner();
    validateContext();
    for (const row of rows) {
      const existing = await db.local_import_lines.get([row.fazenda_id, row.import_id, row.line_number]);
      validateContext();
      if (!existing) await db.local_import_lines.add(row);
      validateContext();
    }
    await owner.assertTransactionOwner();
  });
  const chunks: ImportPersistResult["chunks"] = [];
  // Existing gesture attribution proves which rows were already enqueued on a retry.
  const queuedLines = new Map<number, "imported" | "conflict" | "retryable">();
  {
    const gestures = await db.queue_gestures.where("fazenda_id").equals(preview.fazendaId).toArray();
    await owner.assertCurrent();
    for (const gesture of gestures) {
      for (const line of gesture.import_lines ?? []) {
        const sourceChunk = preview.chunks.find((chunk) => chunk.lineNumbers.includes(line.line));
        const expectedOpId = sourceChunk && deterministicImportUuid(`${preview.fazendaId}|${preview.importId}|${sourceChunk.chunkId}|line|${line.line}`);
        if (line.import_id !== preview.importId || line.entity !== preview.entity || line.client_op_id !== expectedOpId) continue;
        const op = await db.queue_ops.get(line.client_op_id);
        owner.assertSync();
        const audit = gesture.operation_results?.find((entry) => entry.matched && entry.op_id === line.client_op_id);
        const pending = op && op.sync_state !== "REJECTED" && ["PENDING", "SYNCING"].includes(gesture.status);
        const status = pending || audit?.status === "APPLIED" || audit?.status === "APPLIED_ALTERED"
          ? "imported" : op?.sync_state === "REJECTED" || audit?.status === "REJECTED" || audit?.status === "CONFLICT"
            ? "conflict" : "retryable";
        queuedLines.set(line.line, status);
      }
    }
  }
  const failedIds = new Set<string>();

  let contextChanged = false;
  for (const originalChunk of preview.chunks) {
    try { validateContext(); } catch {
      contextChanged = true;
      for (const item of items) if (item.status === "skipped") { item.status = "retryable"; item.message = "Fazenda ativa alterada; importação interrompida."; }
      break;
    }
    const eligible: OperationInput[] = [];
    const lineNumbers: number[] = [];
    for (const [index, operation] of originalChunk.operations.entries()) {
      const lineNumber = originalChunk.lineNumbers[index]!;
      const item = items.find((entry) => entry.lineNumber === lineNumber);
      const priorStatus = queuedLines.get(lineNumber);
      if (priorStatus) {
        if (item) item.status = priorStatus;
        if (priorStatus !== "imported" && typeof operation.record.id === "string") failedIds.add(operation.record.id);
        continue;
      }
      const blocked = preview.entity === "animais" &&
        [operation.record.pai_id, operation.record.mae_id].some((id) => typeof id === "string" && failedIds.has(id));
      if (blocked) {
        if (typeof operation.record.id === "string") failedIds.add(operation.record.id);
        if (item) { item.status = "retryable"; item.message = "Progenitor não foi salvo; tente novamente após resolver a linha relacionada."; }
      } else {
        eligible.push(operation);
        lineNumbers.push(lineNumber);
      }
    }
    if (!eligible.length) continue;
    const chunk = { ...originalChunk, operations: eligible, lineNumbers };
    try {
      await createGestureFn(preview.fazendaId, chunk.operations, {
        validateContext,
        requiredOwnerUserId: owner.userId,
        clientTxId: deterministicImportUuid(
          `${preview.fazendaId}|${preview.importId}|${chunk.chunkId}|tx${chunk.lineNumbers.length === originalChunk.lineNumbers.length ? "" : `|${chunk.lineNumbers.join(",")}`}`,
        ),
        clientOpIds: chunk.lineNumbers.map((lineNumber) =>
          deterministicImportUuid(
            `${preview.fazendaId}|${preview.importId}|${chunk.chunkId}|line|${lineNumber}`,
          ),
        ),
        ...(preview.entity === "animais"
          ? {
              enforceAnimalIdentificationUnique: true,
              animalIdentificationKey: normalizeAnimalIdentifier,
            }
          : {}),
      });
      await owner.assertCurrent();
      chunks.push({
        chunkId: chunk.chunkId,
        status: "imported",
        lineNumbers: chunk.lineNumbers,
      });
      for (const lineNumber of chunk.lineNumbers) {
        const item = items.find(
          (candidate) => candidate.lineNumber === lineNumber,
        );
        if (item) item.status = "imported";
      }
    } catch (error) {
      await owner.assertCurrent();
      try { validateContext(); } catch {
        contextChanged = true;
        for (const item of items) if (item.status === "skipped") { item.status = "retryable"; item.message = "Fazenda ativa alterada; importação interrompida."; }
        break;
      }
      for (const operation of chunk.operations) {
        if (preview.entity === "animais" && typeof operation.record.id === "string") failedIds.add(operation.record.id);
      }
      const errorRecord =
        error && typeof error === "object"
          ? (error as Record<string, unknown>)
          : null;
      const message =
        typeof errorRecord?.message === "string"
          ? errorRecord.message
          : "Falha de persistência.";
      const duplicateIdentity =
        errorRecord?.code === "ANIMAL_IDENTIFICATION_DUPLICATE" &&
        typeof errorRecord.identification === "string"
          ? normalizeAnimalIdentifier(errorRecord.identification)
          : null;
      const diagnostic = getCreateGestureDiagnostic(error);
      const cause =
        error && typeof error === "object" && "cause" in error
          ? (error as { cause?: unknown }).cause
          : undefined;
      const causeRecord =
        cause && typeof cause === "object"
          ? (cause as Record<string, unknown>)
          : null;
      const technicalError: NonNullable<
        ImportPersistResult["chunks"][number]["technicalError"]
      > = {
        code: "CREATE_GESTURE_FAILED",
        name:
          typeof errorRecord?.name === "string"
            ? errorRecord.name
            : typeof error,
        message,
        ...(typeof errorRecord?.stack === "string"
          ? { stack: errorRecord.stack }
          : {}),
        ...(typeof causeRecord?.message === "string"
          ? {
              cause: {
                name:
                  typeof causeRecord.name === "string"
                    ? causeRecord.name
                    : typeof cause,
                message: causeRecord.message,
              },
            }
          : {}),
        chunkId: chunk.chunkId,
        lineNumbers: chunk.lineNumbers,
        ...(diagnostic
          ? {
              createGesture: {
                stage: diagnostic.stage,
                ...(diagnostic.clientTxId
                  ? { clientTxId: diagnostic.clientTxId }
                  : {}),
                operationCount: diagnostic.operationCount,
                ...(diagnostic.operationIndex === undefined
                  ? {}
                  : { operationIndex: diagnostic.operationIndex }),
                ...(diagnostic.table ? { table: diagnostic.table } : {}),
                ...(diagnostic.action ? { action: diagnostic.action } : {}),
                ...(diagnostic.error.dexie
                  ? { dexie: diagnostic.error.dexie }
                  : {}),
              },
            }
          : {}),
      };
      console.error("[import-v2] createGesture failed", technicalError);
      chunks.push({
        chunkId: chunk.chunkId,
        status: "retryable",
        lineNumbers: chunk.lineNumbers,
        technicalError,
      });
      for (const lineNumber of chunk.lineNumbers) {
        const item = items.find(
          (candidate) => candidate.lineNumber === lineNumber,
        );
        if (item) {
          const line = preview.lineResults.find(
            (candidate) => candidate.lineNumber === lineNumber,
          );
          const isConflict =
            duplicateIdentity !== null &&
            line?.identity !== null &&
            line?.identity !== undefined &&
            normalizeAnimalIdentifier(line.identity) === duplicateIdentity;
          item.status = isConflict ? "conflict" : "retryable";
          item.message = isConflict
            ? `Identificação "${line.identity}" foi cadastrada durante a importação.`
            : message;
        }
      }
    }
  }

  if (!contextChanged) await db.transaction("rw", db.local_import_lines, db.local_ownership, async () => {
    await owner.assertTransactionOwner();
    validateContext();
    for (const item of items) {
      validateContext();
      const localStatus = item.status === "imported" ? "queued" : item.status === "rejected" ? "preview_error" :
        item.status === "conflict" ? "conflict" : item.status === "retryable" ? "retryable" : "not_submitted";
      await db.local_import_lines.update([preview.fazendaId, preview.importId, item.lineNumber], {
        local_status: localStatus, ...(item.message ? { message: item.message } : {}),
      });
      validateContext();
    }
    await owner.assertTransactionOwner();
  });
  await owner.assertCurrent();
  const imported = items.filter((item) => item.status === "imported").length;
  const conflicts = items.filter((item) => item.status === "conflict").length;
  const retryable = items.filter((item) => item.status === "retryable").length;
  const skipped = items.filter((item) => item.status === "skipped").length;
  return {
    importId: preview.importId,
    chunks,
    items,
    summary: {
      ...preview.summary,
      valid: imported,
      imported,
      conflicts,
      retryable,
      skipped,
    },
  };
  } finally { owner.close(); }
}
