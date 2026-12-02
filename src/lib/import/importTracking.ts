import { beginImportOwnership } from "./importOwnership";
import { db } from "@/lib/offline/db";
import type { ImportEntity } from "./importV2";

export interface ImportHistoryLine {
  importId: string;
  lineNumber: number;
  identity: string;
  status: "pending" | "applied" | "rejected" | "unknown" | "preview_error" | "retryable" | "not_submitted" | "conflict";
  reason?: string;
  createdAt: string;
}

export async function loadImportHistory(fazendaId: string, entity: ImportEntity): Promise<ImportHistoryLine[]> {
  if (!fazendaId) return [];
  const owner = await beginImportOwnership();
  try {
  const result = await db.transaction("r", [db.local_ownership, db.queue_gestures, db.queue_ops, db.queue_rejections, db.local_import_lines], async () => {
  await owner.assertTransactionOwner();
  const gestures = await db.queue_gestures.where("fazenda_id").equals(fazendaId).toArray();
  owner.assertSync();
  const allLines = gestures.flatMap((gesture) => gesture.import_lines ?? []);
  const [operations, rejections] = await Promise.all([
    db.queue_ops.bulkGet(allLines.map((line) => line.client_op_id)),
    db.queue_rejections.where("fazenda_id").equals(fazendaId).toArray(),
  ]);
  owner.assertSync();
  const operationsById = new Map(operations.filter((op) => op !== undefined).map((op) => [op.client_op_id, op]));
  const lines: ImportHistoryLine[] = [];
  for (const gesture of gestures) {
    for (const line of gesture.import_lines ?? []) {
      if (line.entity !== entity) continue;
      const audit = gesture.operation_results?.find((entry) => entry.matched && entry.op_id === line.client_op_id);
      const op = operationsById.get(line.client_op_id);
      const rejection = rejections.find((item) => item.client_tx_id === gesture.client_tx_id && item.client_op_id === line.client_op_id);
      const pending = op && op.sync_state !== "REJECTED" && ["PENDING", "SYNCING"].includes(gesture.status);
      const status: ImportHistoryLine["status"] = pending ? "pending"
        : audit?.status === "APPLIED" || audit?.status === "APPLIED_ALTERED" ? "applied"
          : audit?.status === "REJECTED" || audit?.status === "CONFLICT" || op?.sync_state === "REJECTED" || Boolean(rejection)
            ? "rejected" : "unknown";
      lines.push({ importId: line.import_id, lineNumber: line.line, identity: line.identity, status,
        ...(status === "rejected" && (audit?.reason_message ?? rejection?.reason_message) ? { reason: audit?.reason_message ?? rejection?.reason_message } : {}), createdAt: gesture.created_at });
    }
  }
  const reported = new Set(lines.map((line) => `${line.importId}|${line.lineNumber}`));
  const localRows = await db.local_import_lines.where("fazenda_id").equals(fazendaId).toArray();
  owner.assertSync();
  for (const line of localRows) {
    if (line.entity !== entity || reported.has(`${line.import_id}|${line.line_number}`)) continue;
    lines.push({ importId: line.import_id, lineNumber: line.line_number, identity: line.identity,
      status: line.local_status === "queued" ? "unknown" : line.local_status,
      ...(line.message ? { reason: line.message } : {}), createdAt: line.created_at });
  }
  await owner.assertTransactionOwner();
  return lines.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.lineNumber - b.lineNumber);
  });
  await owner.assertCurrent();
  return result;
  } finally { owner.close(); }
}
