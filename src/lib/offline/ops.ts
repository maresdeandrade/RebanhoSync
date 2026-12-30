import { assertInventoryFarmContext, getInventoryFarmContextStores } from "@/lib/inventory/inventoryFarmContext";
import { db } from "./db";
import { getClientId } from "./clientIdentity";
export { getClientId } from "./clientIdentity";
import { prepareMovementIntents } from "./movement";
import { prepareLotPastureIntent } from "./lotPastureMovement";
import { buildReproductionCommandOperation } from "./reproductionCommand";
import { draftVersions, packDraftVersions } from "./animalEditDrafts";
import type {
  Animal,
  Gesture,
  InsumoLote,
  Operation,
  OperationInput,
  Rejection,
  SanitarioAgendaAnimalLocalV2,
  SanitarioAgendaCreateDraftV2,
  SanitarioAgendaLocalV2,
} from "./types";
import { getLocalStoreName } from "./tableMap";
import { normalizeTableMutationRecord } from "./mutationRecord";
import { buildCreateAgendaOperation } from "./sanitarioV2Cutover";
import { prepareSanitaryCommandV3 } from "@/lib/sanitario/execution/sanitaryAdmissionV3";
import {
  assertValidAnimalTaxonomyFactsContract,
  readTaxonomyFactsRecord,
} from "@/lib/animals/taxonomyFactsContract";
import { buildCommercialPurchaseQueueOperation, getPendingCommercialPurchaseRecords } from "@/lib/comercial/animalPurchaseSync";
import { buildCommercialOperationQueueOperation, getPendingCommercialOperationRecords } from "@/lib/comercial/commercialOperationSync";
import { normalizeAnimalIdentifier } from "@/lib/animals/registration";
import { canEnqueueBirthSanitaryAgendaV2 } from "@/lib/sanitario/agenda/sanitaryPlanningSyncV2";

export type CreateGestureDiagnostic = {
  stage: string;
  clientTxId?: string;
  operationCount: number;
  operationIndex?: number;
  table?: string;
  action?: string;
  error: {
    name: string;
    message: string;
    stack?: string;
    cause?: { name: string; message: string };
    dexie?: Record<string, unknown>;
  };
};

export class AnimalIdentificationDuplicateError extends Error {
  readonly code = "ANIMAL_IDENTIFICATION_DUPLICATE";

  constructor(readonly identification: string) {
    super("ANIMAL_IDENTIFICATION_DUPLICATE");
    this.name = "AnimalIdentificationDuplicateError";
  }
}

const createGestureDiagnostics = new WeakMap<object, CreateGestureDiagnostic>();

function describeCreateGestureError(error: unknown) {
  const value =
    error && typeof error === "object"
      ? (error as Record<string, unknown>)
      : null;
  const cause = value?.cause;
  const causeRecord =
    cause && typeof cause === "object"
      ? (cause as Record<string, unknown>)
      : null;
  const dexieKeys = ["inner", "failures", "failuresByPos", "failedKeys"];
  const dexie = value
    ? Object.fromEntries(
        dexieKeys
          .filter((key) => value[key] !== undefined)
          .map((key) => [key, value[key]]),
      )
    : {};
  return {
    name: typeof value?.name === "string" ? value.name : typeof error,
    message: typeof value?.message === "string" ? value.message : String(error),
    ...(typeof value?.stack === "string" ? { stack: value.stack } : {}),
    ...(typeof causeRecord?.message === "string"
      ? {
          cause: {
            name:
              typeof causeRecord.name === "string" ? causeRecord.name : typeof cause,
            message: causeRecord.message,
          },
        }
      : {}),
    ...(Object.keys(dexie).length > 0 ? { dexie } : {}),
  };
}

function recordCreateGestureFailure(
  error: unknown,
  context: Omit<CreateGestureDiagnostic, "error">,
): never {
  const diagnostic = { ...context, error: describeCreateGestureError(error) };
  if (error && typeof error === "object") {
    createGestureDiagnostics.set(error, diagnostic);
  }
  console.error("[createGesture] failed", diagnostic);
  throw error;
}

export function getCreateGestureDiagnostic(error: unknown) {
  return error && typeof error === "object"
    ? createGestureDiagnostics.get(error)
    : undefined;
}

function getRecordKey(record: Record<string, unknown>): string | null {
  if (typeof record.id === "string") return record.id;
  if (typeof record.evento_id === "string") return record.evento_id;
  if (typeof record.user_id === "string") return record.user_id;
  if (
    typeof record.fazenda_id === "string" &&
    typeof record.id !== "string" &&
    typeof record.evento_id !== "string" &&
    typeof record.user_id !== "string"
  ) {
    return record.fazenda_id;
  }
  return null;
}

function assertAllowedOfflinePushSurface(op: OperationInput) {
  const localStoreName = getLocalStoreName(op.table);

  if (op.table === "animais_sociedade") {
    throw new Error(
      "LEGACY_SOCIETY_WRITE_BLOCKED: use sociedades_pecuarias/sociedade_animais",
    );
  }

  if (op.table.startsWith("state_")) {
    throw new Error(
      `STATE_PUSH_BLOCKED: ${op.table} is a read-model surface and cannot generate queue_ops`,
    );
  }

  if (localStoreName.startsWith("catalog_")) {
    throw new Error(
      `CATALOG_PUSH_BLOCKED: ${op.table} is pull-only and cannot generate queue_ops`,
    );
  }

  if (
    localStoreName === "ops_sanitario_agenda_v2" ||
    localStoreName === "ops_sanitario_agenda_animais_v2"
  ) {
    throw new Error(
      `SANITARIO_AGENDA_V2_PULL_ONLY: ${op.table} is synced remote-to-local in this phase`,
    );
  }

  if (localStoreName === "ops_sanitario_agenda_closures_v2") {
    const closureType = op.record?.closure_type;
    const executionEventoId = op.record?.execution_evento_id;

    if (
      closureType === "executed_with_event" ||
      closureType === "partially_executed_with_event" ||
      executionEventoId != null
    ) {
      throw new Error("SANITARIO_AGENDA_CLOSURE_EXECUTION_BLOCKED_IN_12E4");
    }
  }
}

type CreateGestureOptions = {
  /** Explicit client recording instant shared by a compound command's effects. */
  clientRecordedAt?: string;
  validateContext?: () => void;
  requiredOwnerUserId?: string;
  enforceOperationalMovementEligibility?: boolean;
  enforceAnimalIdentificationUnique?: boolean;
  animalIdentificationKey?: (identification: string) => string;
  animalEditBaseline?: Animal;
  animalDraftSubmission?: { userId: string; farmId: string; animalId: string; versionId: string; confirmedVersions?: string[] };
  sanitarioAgendaV2?: readonly SanitarioAgendaCreateDraftV2[];
  enqueueSanitarioAgendaV2?: boolean;
  deathConsequences?: { animalId: string; eventId: string };
  clientTxId?: string;
  clientOpIds?: readonly string[];
};

async function assertOperationalMovementEligibility(fazendaId: string, movement: Awaited<ReturnType<typeof prepareMovementIntents>>) {
  for (const operation of movement.prepared) {
    const record = operation.record;
    const animal = await db.state_animais.get(String(record.subject_id));
    const destination = await db.state_lotes.get(String(record.to_lote_id));
    if (record.movement_mode !== "operational" || !animal || animal.fazenda_id !== fazendaId || animal.deleted_at || animal.status !== "ativo" ||
        !destination || destination.fazenda_id !== fazendaId || destination.deleted_at || destination.status !== "ativo" || animal.lote_id === destination.id) {
      throw new Error("MOVEMENT_OPERATIONAL_ELIGIBILITY_CHANGED");
    }
  }
}

function hasExistingOperationSet(
  existingOps: Operation[],
  ops_input: OperationInput[],
  clientOpIds: readonly string[] | undefined,
) {
  const expectedOpIds = clientOpIds ?? [];
  return (
    expectedOpIds.length === ops_input.length &&
    expectedOpIds.every((clientOpId) =>
      existingOps.some((operation) => operation.client_op_id === clientOpId),
    )
  );
}

function materializeGestureMovement(
  ops_input: OperationInput[],
  options: CreateGestureOptions,
  movement: Awaited<ReturnType<typeof prepareMovementIntents>> | Awaited<ReturnType<typeof prepareLotPastureIntent>> | null,
  movementTx: string,
) {
  if (!movement) return { ops_input, options };
  return {
    ops_input: movement.local,
    options: { ...options, clientTxId: movementTx, clientOpIds: movement.ids },
  };
}

function assertMovementWriterBoundary(ops_input: OperationInput[]) {
  // Old Animal→Lote bundles are never reinterpreted as commands.
  if (
    ops_input.some(
      (op) =>
        op.table === "eventos" &&
        op.record?.dominio === "movimentacao" &&
        op.record?.animal_id,
    )
  ) {
    throw new Error("LEGACY_ANIMAL_MOVEMENT_WRITER_DISABLED");
  }
  if (
    ops_input.some(
      (op) =>
        op.table === "animais" &&
        op.action === "UPDATE" &&
        Object.prototype.hasOwnProperty.call(op.record, "lote_id") &&
        !["vendido", "morto", "retirado"].includes(op.record.status),
    )
  ) {
    throw new Error("GENERIC_ANIMAL_LOCATION_WRITER_DISABLED");
  }
}

function assertDeathCancellationBoundary(operations: OperationInput[]) {
  for (const operation of operations) {
    if (!operation.death_cancel) continue;
    const { animal_id, event_id } = operation.death_cancel;
    if (
      operation.table !== "agenda_itens" || operation.action !== "UPDATE" ||
      typeof operation.record.id !== "string" || operation.record.status !== "cancelado" ||
      !operations.some((event) => event.table === "eventos" && event.action === "INSERT" &&
        event.record.id === event_id && event.record.dominio === "obito" && event.record.animal_id === animal_id)
    ) throw new Error("OBITO_AGENDA_INVALID_COMMAND");
  }
}

async function assertSanitaryWriterBoundary(fazenda_id: string, ops_input: OperationInput[]) {
  // The generic gesture cannot create or indirectly complement a sanitary fact.
  // Planning drafts below keep their own atomic local materialization.
  for (const op of ops_input) {
    const remote = op.table.replace(/^event_/, "");
    if (op.record.domain === "sanitario_v2") {
      if (op.record.contract_version !== 3) throw new Error("SANITARIO_CLIENT_CONTRACT_OUTDATED");
      prepareSanitaryCommandV3(op.record);
      continue;
    }
    if (remote === "eventos_sanitario" || op.record.dominio === "sanitario") throw new Error("SANITARIO_SINGLE_ADMISSION_REQUIRED");
    await assertNonSanitarySource(fazenda_id, op);
  }
}

async function assertNonSanitarySource(fazendaId: string, op: OperationInput) {
  const sourceId = op.record.corrige_evento_id ?? op.record.evento_id ?? op.record.source_evento_id;
  if (typeof sourceId !== "string") return;
  const source = await db.event_eventos.get(sourceId);
  if (source?.fazenda_id === fazendaId && source.dominio === "sanitario") throw new Error("SANITARIO_SINGLE_ADMISSION_REQUIRED");
}

function assertDeathConsequencesEvent(operations: OperationInput[], options: CreateGestureOptions) {
  if (options.deathConsequences && !operations.some((op) => op.table === "eventos" && op.action === "INSERT" &&
      op.record.id === options.deathConsequences?.eventId && op.record.animal_id === options.deathConsequences.animalId &&
      op.record.dominio === "obito")) throw new Error("OBITO_CONSEQUENCES_EVENT_REQUIRED");
}

function deathRejectionStores(operations: Operation[]) {
  return operations.some((op) => op.death_cancel) ? [db.queue_rejections] : [];
}

function sanitaryGestureStores(hasAgendas: boolean, hasDeathConsequences: boolean) {
  return hasAgendas || hasDeathConsequences
    ? [db.ops_sanitario_agenda_v2, db.ops_sanitario_agenda_animais_v2]
    : [];
}

async function assertUniqueAnimalIdentifications(
  fazendaId: string,
  ops: Operation[],
  identityKey: (identification: string) => string = normalizeAnimalIdentifier,
) {
  const candidates = ops.filter((op) => op.table === "animais" &&
    (op.action === "UPDATE" || op.action === "INSERT") &&
    typeof op.record.identificacao === "string");
  const seen = new Map<string, string>();
  const animals = await db.state_animais.where("fazenda_id").equals(fazendaId).toArray();
  const queued = await db.queue_ops.toArray();
  for (const candidate of candidates) {
    const identification = candidate.record.identificacao as string;
    const id = String(candidate.record.id);
    const key = identityKey(identification);
    if (!key) throw new Error("ANIMAL_IDENTIFICATION_INVALID");
    const prior = seen.get(key);
    if (prior && prior !== id) throw new AnimalIdentificationDuplicateError(identification);
    seen.set(key, id);
    if (animals.some((animal) => (candidate.action === "INSERT" || animal.id !== id) && identityKey(animal.identificacao) === key)) {
      throw new AnimalIdentificationDuplicateError(identification);
    }
    for (const op of queued) {
      if (op.action !== "INSERT" && op.action !== "UPDATE") continue;
      const pendingAnimals = op.table === "animais"
        ? [op.record]
        : op.action !== "INSERT" || op.record.operation_type === "venda"
          ? []
          : [...getPendingCommercialOperationRecords(op), ...getPendingCommercialPurchaseRecords(op)]
              .filter((entry) => entry.table === "animais").map((entry) => entry.record);
      if (!pendingAnimals.some((record) => (candidate.action === "INSERT" || record.id !== id) && record.fazenda_id === fazendaId &&
          typeof record.identificacao === "string" && identityKey(record.identificacao) === key)) continue;
      const gesture = await db.queue_gestures.get(op.client_tx_id);
      if (gesture && !["DONE", "REJECTED"].includes(gesture.status)) {
        throw new AnimalIdentificationDuplicateError(identification);
      }
    }
  }
}

const animalEditFields = [
  "id", "fazenda_id", "identificacao", "sexo", "status", "lote_id", "especie",
  "data_nascimento", "data_entrada", "pai_id", "mae_id", "nome", "rfid",
  "origem", "raca", "papel_macho", "habilitado_monta", "payload", "deleted_at",
] as const;

function canonicalAnimalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalAnimalValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, canonicalAnimalValue(item)]));
  }
  return value ?? null;
}

async function assertAnimalEditBaseline(fazendaId: string, baseline: Animal, ops: Operation[]) {
  const updates = ops.filter((op) => op.table === "animais" && op.action === "UPDATE");
  if (updates.length !== 1 || updates[0].record.id !== baseline.id || baseline.fazenda_id !== fazendaId) {
    throw new Error("ANIMAL_EDIT_STALE");
  }
  const current = await db.state_animais.get(baseline.id);
  if (!current || current.fazenda_id !== fazendaId) throw new Error("ANIMAL_EDIT_STALE");
  if (!Number.isSafeInteger(current.revision) || Number(current.revision) < 1) {
    throw new Error("ANIMAL_REVISION_PENDING");
  }
  const changed = animalEditFields.some((field) =>
    JSON.stringify(canonicalAnimalValue(current[field])) !== JSON.stringify(canonicalAnimalValue(baseline[field])),
  );
  if (changed || (Number(baseline.revision) > 0
    ? baseline.revision !== current.revision
    : current.revision !== 1)) {
    throw new Error("ANIMAL_EDIT_STALE");
  }
}

export const createGesture = async (
  fazenda_id: string,
  ops_input: OperationInput[],
  options: CreateGestureOptions = {},
) => {
  const { validateContext = () => undefined } = options;
  validateContext();
  await assertSanitaryWriterBoundary(fazenda_id, ops_input);
  assertMovementWriterBoundary(ops_input);
  assertDeathCancellationBoundary(ops_input);
  assertDeathConsequencesEvent(ops_input, options);
  if (options.clientTxId && ops_input.length === 1 && ops_input[0].table === "movement_lot_pasture_v1") {
    const prior = await db.queue_gestures.get(options.clientTxId);
    if (prior) {
      const existing = await db.queue_ops.where("client_tx_id").equals(options.clientTxId).toArray();
      const candidate = ops_input[0].record as Record<string, unknown>;
      const keys = ["event_id", "lote_id", "from_pasto_id", "to_pasto_id", "occurred_at"];
      if (prior.fazenda_id !== fazenda_id || existing.length !== 1 || existing[0].table !== "movement_lot_pasture_v1" || existing[0].client_op_id !== options.clientOpIds?.[0] ||
          Object.keys(candidate).some(key => !keys.includes(key)) || keys.some(key => !Object.prototype.hasOwnProperty.call(candidate, key) || candidate[key] !== existing[0].record[key])) throw new Error("CLIENT_TX_ID_REUSE_CONFLICT");
      validateContext();
      return options.clientTxId;
    }
  }
  const movementTx = options.clientTxId ?? crypto.randomUUID();
  const animalMovement = ops_input.some(op => op.table === "movement_v1")
    ? await prepareMovementIntents(fazenda_id, ops_input, movementTx, options.clientOpIds) : null;
  const lotDrafts = ops_input.filter(op => op.table === "movement_lot_pasture_v1");
  if (lotDrafts.length && (ops_input.length !== 1 || animalMovement)) throw new Error("LOT_PASTURE_MIXED_GESTURE_UNSUPPORTED");
  const lotMovement = lotDrafts.length ? await prepareLotPastureIntent(fazenda_id, lotDrafts[0], movementTx, options.clientOpIds?.[0] ?? crypto.randomUUID()) : null;
  const movement = lotMovement ?? animalMovement;
  ({ ops_input, options } = materializeGestureMovement(ops_input, options, movement, movementTx));
  for (const [operationIndex, op] of ops_input.entries()) {
    try {
      assertAllowedOfflinePushSurface(op);
    } catch (error) {
      recordCreateGestureFailure(error, {
        stage: "validate-input",
        operationCount: ops_input.length,
        operationIndex,
        table: op.table,
        action: op.action,
      });
    }
  }

  const client_tx_id = options.clientTxId ?? crypto.randomUUID();
  const client_recorded_at = options.clientRecordedAt ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(client_recorded_at))) throw new Error("CLIENT_RECORDED_AT_INVALID");
  let client_id: string;
  try {
    client_id = getClientId();
  } catch (error) {
    recordCreateGestureFailure(error, {
      stage: "create-identifiers",
      clientTxId: client_tx_id,
      operationCount: ops_input.length,
    });
  }

  let existingGesture: Gesture | undefined;
  try {
    existingGesture = await db.queue_gestures.get(client_tx_id);
  } catch (error) {
    recordCreateGestureFailure(error, {
      stage: "check-existing-gesture",
      clientTxId: client_tx_id,
      operationCount: ops_input.length,
    });
  }
  if (existingGesture) {
    const existingOps = await db.queue_ops
      .where("client_tx_id")
      .equals(client_tx_id)
      .toArray();
    const sameOperationSet = hasExistingOperationSet(existingOps, ops_input, options.clientOpIds);
    if (!sameOperationSet) {
      throw new Error("CLIENT_TX_ID_REUSE_CONFLICT");
    }
    validateContext();
    return client_tx_id;
  }

  const gesture: Gesture = {
    client_tx_id,
    fazenda_id,
    client_id,
    status: "PENDING",
    created_at: client_recorded_at,
  };

  const reproductionSubjects = new Set(ops_input.filter(op => op.table === "eventos" && op.action === "INSERT" && op.record?.dominio === "reproducao").map(op => op.record.animal_id));
  const ops: Operation[] = ops_input.map((op, index) => {
    const client_op_id = options.clientOpIds?.[index] ?? crypto.randomUUID();
    let normalizedRecord: Record<string, unknown>;
    try {
      normalizedRecord = normalizeTableMutationRecord(
        op.table,
        op.record,
        fazenda_id,
      );
    } catch (error) {
      recordCreateGestureFailure(error, {
        stage: "normalize-operation",
        clientTxId: client_tx_id,
        operationCount: ops_input.length,
        operationIndex: index,
        table: op.table,
        action: op.action,
      });
    }

    return {
      ...op,
      client_tx_id,
      client_op_id,
      op_order: index,
      created_at: client_recorded_at,
      // Injeta SyncMeta no record (sem created_at/updated_at de negocio)
      record: {
        ...normalizedRecord,
        ...(op.table === "animais" && op.action === "INSERT" && op.record?.payload?.generated_from === "evento_parto"
          ? { created_at: client_recorded_at, updated_at: client_recorded_at } : {}),
        ...(op.table === "animais" && op.action === "UPDATE" && reproductionSubjects.has(op.record.id) ? { updated_at: client_recorded_at } : {}),
        fazenda_id,
        client_id,
        client_op_id,
        client_tx_id,
        client_recorded_at,
      },
    };
  });

  const sanitarioAgendaV2 = (options.sanitarioAgendaV2 ?? []).map(
    (draft, index) => {
      const client_op_id = crypto.randomUUID();
      const domain_op_id = crypto.randomUUID();
      const agenda: SanitarioAgendaLocalV2 = {
        ...draft.agenda,
        obrigacao_origem_agenda_id: draft.agenda.id,
        fazenda_id,
        client_id,
        client_op_id,
        client_tx_id,
        client_recorded_at,
        server_received_at: client_recorded_at,
        created_at: client_recorded_at,
        updated_at: client_recorded_at,
        revision: 0,
        contract_version: 3,
        domain_op_id,
      };
      const animal: SanitarioAgendaAnimalLocalV2 = {
        agenda_id: agenda.id,
        obrigacao_origem_agenda_id: agenda.id,
        fazenda_id,
        animal_id: draft.animal_id,
        planned_status: "planejado",
        execution_evento_id: null,
        not_executed_reason: null,
        metadata: draft.animal_metadata,
        created_at: client_recorded_at,
        updated_at: client_recorded_at,
      };
      // Keep a local-only, immutable snapshot for intentions that have never
      // entered the sanitary outbox. It is removed before creating an envelope.
      if (!options.enqueueSanitarioAgendaV2 && draft.agenda.metadata?.birth_event_id) {
        agenda.metadata = {
          ...agenda.metadata,
          birth_pending_snapshot_v1: JSON.stringify([agenda, animal]),
        };
      }
      const envelope = options.enqueueSanitarioAgendaV2
        ? buildCreateAgendaOperation(
            {
              clientTxId: client_tx_id,
              clientOpId: client_op_id,
              domainOpId: domain_op_id,
            },
            agenda,
            [animal.animal_id],
          )
        : null;
      const queueOp: Operation | null = envelope
        ? {
            client_op_id,
            client_tx_id,
            op_order: ops.length + index,
            table: "sanitario_v2",
            action: "INSERT",
            record: envelope,
            domain_op_id,
            sync_state: "PENDING",
            created_at: client_recorded_at,
          }
        : null;

      return { agenda, animal, queueOp };
    },
  );
  const importLines: NonNullable<Gesture["import_lines"]> = [];
  for (const op of ops) {
    const payload = op.record?.payload;
    if (op.action === "INSERT" && payload && typeof payload.import_id === "string" &&
        ["animais", "lotes", "pastos"].includes(payload.import_entity) &&
        Number.isSafeInteger(payload.import_line) && typeof payload.import_identity === "string") {
      importLines.push({ import_id: payload.import_id, entity: payload.import_entity,
        line: payload.import_line, identity: typeof op.record.identificacao === "string" ? op.record.identificacao : typeof op.record.nome === "string" ? op.record.nome : payload.import_identity, client_op_id: op.client_op_id });
    }
  }
  if (importLines.length) gesture.import_lines = importLines;
  const commercialOperationQueueOp = buildCommercialOperationQueueOperation(
    ops,
    fazenda_id,
  );
  const commercialPurchaseQueueOp = commercialOperationQueueOp
    ? null
    : buildCommercialPurchaseQueueOperation(ops, fazenda_id);
  const commercialQueueOp =
    commercialOperationQueueOp ?? commercialPurchaseQueueOp;
  const compoundTables = new Set(["animais", "eventos", "eventos_comercial"]);
  const auxiliaryCommercialOps = commercialQueueOp
    ? ops.filter((op) => !compoundTables.has(op.table))
    : [];
  const queueOps = [
    ...(commercialQueueOp
      ? [commercialQueueOp, ...auxiliaryCommercialOps]
      : ops),
    ...sanitarioAgendaV2.flatMap(({ queueOp }) => (queueOp ? [queueOp] : [])),
  ];
  if (ops.some(op => op.table === "eventos" && op.action === "INSERT" && op.record?.dominio === "reproducao")) {
    const reproductionCommand = buildReproductionCommandOperation(ops, fazenda_id);
    if (reproductionCommand.record.detail?.tipo === "parto" && !reproductionCommand.record.event?.corrige_evento_id) {
      for (const op of queueOps) if (op.table === "animais" && op.action === "UPDATE" && op.record.id === reproductionCommand.record.event.animal_id)
        op.reproduction_projection_event_id = reproductionCommand.record.event.id;
    }
    reproductionCommand.reproduction_local_agendas = sanitarioAgendaV2.map(({ agenda, animal, queueOp }) => ({ agenda, animal, queueOp }));
    const calfOps = ops.filter(op => op.table === "animais" && op.action === "INSERT" && op.record?.payload?.birth_event_id === reproductionCommand.record.event.id);
    reproductionCommand.reproduction_local_calves = calfOps;
    const detail = ops.find(op => op.table === "eventos_reproducao" && op.action === "INSERT" && op.record?.evento_id === reproductionCommand.record.event.id)!;
    const replacement = queueOps.flatMap(op => op.client_op_id === reproductionCommand.client_op_id ? [reproductionCommand] : op.client_op_id === detail.client_op_id || calfOps.some(calf => calf.client_op_id === op.client_op_id) ? [] : [op]);
    queueOps.splice(0, queueOps.length, ...replacement);
    queueOps.forEach((op, index) => { op.op_order = index; });
  }
  if (movement) {
    const remaining = queueOps.filter(op => !op.movement_group);
    queueOps.splice(0, queueOps.length, ...remaining, ...movement.prepared);
    queueOps.forEach((op, index) => { op.op_order = index; });
  }

  for (const [operationIndex, op] of queueOps.entries()) {
    try {
      validateOperationPayloadContracts(op);
    } catch (error) {
      recordCreateGestureFailure(error, {
        stage: "validate-operation",
        clientTxId: client_tx_id,
        operationCount: queueOps.length,
        operationIndex,
        table: op.table,
        action: op.action,
      });
    }
  }

  let transactionStage = "transaction-start";
  let transactionOperationIndex: number | undefined;
  const checkBirthSanitaryAdmission = Boolean(options.enqueueSanitarioAgendaV2 && sanitarioAgendaV2.length &&
    ops.some(op => op.table === "eventos_reproducao" && op.action === "INSERT" && op.record.tipo === "parto"));
  const scheduledAnimalEvents = ops.filter(op => op.table === "eventos" && op.action === "INSERT" &&
    op.record.dominio !== "sanitario" && typeof op.record.source_task_id === "string" && typeof op.record.animal_id === "string");
  await db
    .transaction(
      "rw",
      [
        db.queue_gestures,
        db.queue_ops,
        ...(options.animalDraftSubmission ? [db.local_animal_edit_drafts_v2] : []),
        ...(options.animalDraftSubmission || options.requiredOwnerUserId ? [db.local_ownership] : []),
        ...(checkBirthSanitaryAdmission ? [db.local_ownership, db.sync_sanitario_v2_cutovers] : []),
        ...deathRejectionStores(ops),
        ...getAffectedStores(ops),
        ...getInventoryFarmContextStores(ops_input),
        ...(movement ? [db.state_animais] : []),
        ...(scheduledAnimalEvents.length ? [db.state_animais] : []),
        ...(lotMovement ? [db.state_lotes, db.state_pastos, db.state_pasto_ocupacoes] : []),
        ...(movement && options.enforceOperationalMovementEligibility ? [db.state_lotes] : []),
        ...sanitaryGestureStores(sanitarioAgendaV2.length > 0, Boolean(options.deathConsequences)),
      ],
      async () => {
        transactionStage = "write-gesture";
        if (checkBirthSanitaryAdmission && !(await canEnqueueBirthSanitaryAgendaV2(fazenda_id)))
          throw new Error("REPRODUCTION_SANITARY_CONTEXT_CHANGED");
        for (const event of scheduledAnimalEvents) {
          const animal = await db.state_animais.get(event.record.animal_id as string);
          if (animal?.fazenda_id === fazenda_id && animal.status === "retirado")
            throw new Error("AGENDA_ANIMAL_WITHDRAWN");
        }
        const assertRequiredOwner = async () => {
          if (!options.requiredOwnerUserId) return;
          const owner = await db.local_ownership.get("local-session");
          validateContext();
          if (owner?.owner_user_id !== options.requiredOwnerUserId) throw new Error("IMPORT_OWNERSHIP_CHANGED");
        };
        await assertRequiredOwner();
        await movement?.verify();
        if (animalMovement && options.enforceOperationalMovementEligibility) {
          await assertOperationalMovementEligibility(fazenda_id, animalMovement);
        }
        await assertInventoryFarmContext(fazenda_id, ops_input);
        if (ops.some((op) => op.table === "animais" && ["INSERT", "UPDATE"].includes(op.action) && typeof op.record.identificacao === "string")) {
          await assertUniqueAnimalIdentifications(
            fazenda_id,
            ops,
            options.animalIdentificationKey,
          );
        }
        if (options.animalEditBaseline) {
          await assertAnimalEditBaseline(fazenda_id, options.animalEditBaseline, ops);
        }
        if (options.animalDraftSubmission) {
          const draftRef = options.animalDraftSubmission;
          const matching = queueOps.filter(op => op.table === "animais" && op.action === "UPDATE" && op.record.id === draftRef.animalId);
          const owner = await db.local_ownership.get("local-session");
          const draft = await db.local_animal_edit_drafts_v2.get([draftRef.userId, draftRef.farmId, draftRef.animalId]);
          const versions = draftVersions(draft);
          const selected = versions.find(item => item.version_id === draftRef.versionId);
          const confirmed = [...(draftRef.confirmedVersions ?? [])].sort();
          const actual = versions.map(item => item.version_id).sort();
          if (versions.length > 1 && JSON.stringify(actual) !== JSON.stringify(confirmed)) throw new Error("ANIMAL_DRAFT_CONFLICT_CHANGED");
          if (draftRef.farmId !== fazenda_id || owner?.owner_user_id !== draftRef.userId || matching.length !== 1 || !selected ||
              !options.animalEditBaseline || JSON.stringify(canonicalAnimalValue(selected.baseline)) !== JSON.stringify(canonicalAnimalValue(options.animalEditBaseline))) {
            throw new Error("ANIMAL_DRAFT_CHANGED");
          }
          if (selected.submission) throw new Error("ANIMAL_DRAFT_SUBMISSION_PENDING");
          selected.submission = { version_id: selected.version_id, client_tx_id, client_op_id: matching[0].client_op_id };
          await db.local_animal_edit_drafts_v2.put(packDraftVersions(versions)!);
        }
        if (ops_input.some(op => ["sanitary_protocol_adoption_v1", "sanitary_strategic_calendar_v1"].includes(String(op.record.domain)))) {
          const pending = await db.queue_ops.filter(op =>
            ops_input.some(input => input.record.domain === op.record?.domain && ["sanitary_protocol_adoption_v1", "sanitary_strategic_calendar_v1"].includes(String(input.record.domain))) &&
            op.record.fazenda_id === fazenda_id && op.sync_state !== "REJECTED"
          ).first();
          if (pending) throw new Error("PROTOCOL_ADOPTION_PENDING");
        }
        validateContext();
        await db.queue_gestures.add(gesture);
        transactionStage = "write-operations";
        const reproductionCommand = queueOps.find(op => op.table === "reproduction_v1");
        if (reproductionCommand) {
          const pending = (await db.queue_ops.toArray()).filter(op => op.record?.fazenda_id === fazenda_id);
          const predecessors = new Map<string, { client_tx_id: string; client_op_id: string; event_id: string }>();
          for (const previous of pending) {
            if (previous.table === "reproduction_v1" && previous.record?.event?.animal_id === reproductionCommand.record.event.animal_id) {
              const id = String(previous.record.event.id);
              predecessors.set(`${previous.client_tx_id}:${id}`, { client_tx_id: previous.client_tx_id, client_op_id: previous.client_op_id, event_id: id });
            } else if (previous.table === "eventos" && previous.record?.dominio === "reproducao" && previous.record?.animal_id === reproductionCommand.record.event.animal_id && typeof previous.record.id === "string") {
              predecessors.set(`${previous.client_tx_id}:${previous.record.id}`, { client_tx_id: previous.client_tx_id, client_op_id: previous.client_op_id, event_id: previous.record.id });
            } else if (previous.table === "eventos_reproducao" && typeof previous.record?.evento_id === "string") {
              const legacyEvent = await db.event_eventos.get(previous.record.evento_id);
              if (!legacyEvent || legacyEvent.fazenda_id !== fazenda_id || legacyEvent.client_tx_id !== previous.client_tx_id) throw new Error("REPRODUCTION_LEGACY_DEPENDENCY_UNKNOWN");
              const key = `${previous.client_tx_id}:${legacyEvent.id}`;
              if (legacyEvent.animal_id === reproductionCommand.record.event.animal_id && !predecessors.has(key)) predecessors.set(key, { client_tx_id: previous.client_tx_id, client_op_id: previous.client_op_id, event_id: legacyEvent.id });
            }
          }
          reproductionCommand.reproduction_predecessors = [...predecessors.values()];
        }
        await db.queue_ops.bulkAdd(queueOps);

        transactionStage = "apply-local-operation";
        for (const [operationIndex, op] of ops.entries()) {
          transactionOperationIndex = operationIndex;
          await applyOpLocal(op);
        }
        transactionOperationIndex = undefined;
        if (options.deathConsequences) {
          const { animalId, eventId } = options.deathConsequences;
          const participants = await db.ops_sanitario_agenda_animais_v2.where("animal_id").equals(animalId).toArray();
          let nextOrder = queueOps.length;
          for (const participant of participants) {
            if (participant.fazenda_id !== fazenda_id || participant.planned_status !== "planejado" || participant.execution_evento_id) continue;
            const agenda = await db.ops_sanitario_agenda_v2.get(participant.agenda_id);
            if (!agenda || agenda.fazenda_id !== fazenda_id || agenda.deleted_at || agenda.status !== "programada") continue;
            const clientOpId = crypto.randomUUID();
            const domainOpId = crypto.randomUUID();
            const envelope = prepareSanitaryCommandV3({
              domain: "sanitario_v2", contract_version: 3, command: "death_participant", fazenda_id,
              client_op_id: clientOpId, client_tx_id, domain_op_id: domainOpId,
              payload: { agenda_id: agenda.id, animal_id: animalId, death_event_id: eventId },
            });
            await db.queue_ops.add({
              client_op_id: clientOpId, client_tx_id, op_order: nextOrder++, table: "sanitario_v2",
              action: "INSERT", record: envelope, domain_op_id: domainOpId, sync_state: "PENDING", created_at: client_recorded_at,
            });
            await db.ops_sanitario_agenda_animais_v2.put({ ...participant, planned_status: "nao_executado", not_executed_reason: `obito:${eventId}`, updated_at: client_recorded_at });
          }
        }
        if (sanitarioAgendaV2.length > 0) {
          await db.ops_sanitario_agenda_v2.bulkPut(
            sanitarioAgendaV2.map(({ agenda }) => agenda),
          );
          await db.ops_sanitario_agenda_animais_v2.bulkPut(
            sanitarioAgendaV2.map(({ animal }) => animal),
          );
        }
        validateContext();
        await assertRequiredOwner();
      },
    )
    .catch((error) => {
      const op =
        transactionOperationIndex === undefined
          ? undefined
          : ops[transactionOperationIndex];
      recordCreateGestureFailure(error, {
        stage: transactionStage,
        clientTxId: client_tx_id,
        operationCount: queueOps.length,
        ...(transactionOperationIndex === undefined
          ? {}
          : { operationIndex: transactionOperationIndex }),
        ...(op ? { table: op.table, action: op.action } : {}),
      });
    });

  return client_tx_id;
};

function validateOperationPayloadContracts(op: Operation) {
  if (
    op.table !== "animais" ||
    (op.action !== "INSERT" && op.action !== "UPDATE")
  ) {
    return;
  }

  const payload =
    op.record && typeof op.record === "object" && !Array.isArray(op.record)
      ? op.record.payload
      : undefined;
  const taxonomyFacts = readTaxonomyFactsRecord(payload);

  if (!taxonomyFacts) return;

  assertValidAnimalTaxonomyFactsContract(taxonomyFacts);
}

async function persistExpectedAnimalRevision(
  op: Operation,
  existing: { revision?: unknown } | undefined,
) {
  if (op.table !== "animais" || op.expected_revision !== undefined) return;

  const remoteRevision = existing?.revision;
  if (!Number.isSafeInteger(remoteRevision) || Number(remoteRevision) < 1) return;

  op.expected_revision = Number(remoteRevision);
  await db.queue_ops.update(op.client_op_id, {
    expected_revision: Number(remoteRevision),
  });
}

function isOrdinaryDeathAgenda(item: { dominio?: string }) {
  return typeof item.dominio === "string" && item.dominio !== "sanitario";
}

function validLocalDeathAgenda(op: Operation, item: { fazenda_id?: string; animal_id?: string | null; status?: string; deleted_at?: string | null; dominio?: string } | undefined) {
  return Boolean(op.death_cancel && item && !item.deleted_at && isOrdinaryDeathAgenda(item) &&
    item.fazenda_id === op.record.fazenda_id && item.animal_id === op.death_cancel.animal_id &&
    item.status === "agendado");
}

function unavailableDeathAgenda(op: Operation, existing: Parameters<typeof validLocalDeathAgenda>[1]): { reason: string; resultStatus: "CONFLICT" | "REJECTED" } {
  const sameContext = existing && existing.fazenda_id === op.record.fazenda_id &&
    existing.animal_id === op.death_cancel!.animal_id && !existing.deleted_at && isOrdinaryDeathAgenda(existing);
  return {
    reason: sameContext ? "OBITO_AGENDA_LOCAL_CONFLICT" : "OBITO_AGENDA_LOCAL_NOT_FOUND",
    resultStatus: sameContext ? "CONFLICT" : "REJECTED",
  };
}

export const applyOpLocal = async (op: Operation) => {
  if (["sanitary_protocol_adoption_v1", "sanitary_strategic_calendar_v1"].includes(String(op.record.domain))) return;
  const localStoreName = getLocalStoreName(op.table);
  const store = db.table(localStoreName);

  if (!store) {
    console.error(`[ops] Store ${localStoreName} not found in database.`);
    return;
  }

  if (op.action === "INSERT") {
    await store.put(op.record);
    return;
  }

  const recordKey = getRecordKey(op.record);
  if (!recordKey) {
    console.error(
      `[ops] ${op.action} skipped for ${op.table}: missing primary key in record`,
    );
    return;
  }

  const existing = await store.get(recordKey);
  if (op.death_cancel && !validLocalDeathAgenda(op, existing)) {
    const { reason, resultStatus } = unavailableDeathAgenda(op, existing);
    await db.queue_ops.update(op.client_op_id, { sync_state: "REJECTED", blocked_reason: reason });
    await db.queue_rejections.add({
      client_tx_id: op.client_tx_id, client_op_id: op.client_op_id,
      fazenda_id: op.record.fazenda_id, table: op.table, action: op.action,
      reason_code: reason, reason_message: "Agenda não está disponível para cancelamento por óbito.",
      result_status: resultStatus, created_at: op.created_at,
    });
    return;
  }
  await persistExpectedAnimalRevision(op, existing);

  if (op.action === "UPDATE") {
    if (!op.before_snapshot) {
      op.before_snapshot = existing;
      await db.queue_ops.update(op.client_op_id, { before_snapshot: existing });
    }

    // UPDATE local deve ser patch parcial, nunca replace completo.
    const mergedRecord = existing ? { ...existing, ...op.record } : op.record;
    await store.put(mergedRecord);
    return;
  }

  op.before_snapshot = existing;
  await db.queue_ops.update(op.client_op_id, { before_snapshot: existing });
  await store.update(recordKey, { deleted_at: new Date().toISOString() });
};

export const reapplyOpLocal = async (op: Operation) => {
  if (op.reproduction_projection_event_id && op.table === "animais" && op.action === "UPDATE") return;
  if (["sanitary_protocol_adoption_v1", "sanitary_strategic_calendar_v1"].includes(String(op.record.domain))) return;
  const localStoreName = getLocalStoreName(op.table);
  const store = db.table(localStoreName);
  if (!store) return;

  const recordKey = getRecordKey(op.record);
  if (!recordKey) return;

  if (op.action === "INSERT") {
    await store.put(op.record);
    return;
  }

  if (op.action === "UPDATE") {
    const existing = await store.get(recordKey);
    if (op.death_cancel && !validLocalDeathAgenda(op, existing)) return;
    await persistExpectedAnimalRevision(op, existing);
    await store.put(existing ? { ...existing, ...op.record } : op.record);
    return;
  }

  if (op.action === "DELETE") {
    await store.update(recordKey, {
      deleted_at:
        typeof op.record.deleted_at === "string"
          ? op.record.deleted_at
          : new Date().toISOString(),
    });
  }
};

async function ownsDeathCancellationSnapshot(op: Operation, store: ReturnType<typeof db.table>) {
  const recordKey = getRecordKey(op.record);
  if (!recordKey) return false;
  const current = await store.get(recordKey) as Record<string, unknown> | undefined;
  return Boolean(current && current.client_op_id === op.client_op_id &&
    current.fazenda_id === op.record.fazenda_id && current.animal_id === op.death_cancel!.animal_id);
}

export const rollbackOpLocal = async (op: Operation) => {
  if (op.reproduction_projection_event_id && op.table === "animais" && op.action === "UPDATE") return;
  if (["sanitary_protocol_adoption_v1", "sanitary_strategic_calendar_v1"].includes(String(op.record.domain))) return;
  const { isSanitaryEvidenceOperation } = await import("./sanitaryFoundationRecovery");
  // A rejected stock projection can be rolled back without discarding its
  // immutable queue envelope or the confirmed sanitary fact (C06 + V3).
  if (isSanitaryEvidenceOperation(op) && !isSanitaryStockRetry(op)) return;
  if (!op.before_snapshot && op.action !== "INSERT") return;

  const localStoreName = getLocalStoreName(op.table);
  const store = db.table(localStoreName);
  if (!store) return;

  if (op.action === "INSERT") {
    const recordKey = getRecordKey(op.record);
    if (!recordKey) return;
    await store.delete(recordKey);
  } else if (op.action === "UPDATE" || op.action === "DELETE") {
    if (op.death_cancel && !(await ownsDeathCancellationSnapshot(op, store))) return;
    if (op.before_snapshot) {
      await store.put(op.before_snapshot);
    }
  }
};

export function getAffectedStores(ops: Operation[]) {
  const tableNames = new Set(ops.map((op) => getLocalStoreName(op.table)));
  return Array.from(tableNames)
    .map((t) => db.table(t))
    .filter(Boolean);
}

async function assertRetryAnimalFarm(operation: Operation, farmId: string) {
  if (operation.table !== "animais") return;
  const animalId = operation.record.id;
  const animal = animalId ? await db.state_animais.get(String(animalId)) : undefined;
  if (animal && animal.fazenda_id !== farmId) {
    throw new Error("REJECTED_OPERATION_IDENTITY_MISMATCH");
  }
}

function isSanitaryStockRetry(op: Operation) {
  return op.action === "INSERT" && op.table === "state_insumo_movimentacoes" && op.record.tipo === "consumo_sanitario";
}

function validSanitaryRetryLot(lot: InsumoLote | undefined, farmId: string, quantity: number): lot is InsumoLote {
  return Boolean(lot && !lot.deleted_at && lot.fazenda_id === farmId && Number.isFinite(quantity) && quantity > 0);
}

async function reserveSanitaryStockRetry(op: Operation, fazendaId: string) {
  const existing = await db.state_insumo_movimentacoes.get(String(op.record.id));
  if (existing) {
    if (existing.client_op_id !== op.client_op_id || existing.fazenda_id !== fazendaId) throw new Error("REJECTED_OPERATION_IDENTITY_MISMATCH");
    return existing.local_stock_reserved === true;
  }
  const lot = await db.state_insumo_lotes.get(String(op.record.insumo_lote_id));
  const quantity = Number(op.record.quantidade_base);
  if (!validSanitaryRetryLot(lot, fazendaId, quantity))
    throw new Error("SANITARIO_INVENTORY_RETRY_INVALID");
  if (lot.saldo_atual_base < quantity) throw new Error("SANITARIO_INVENTORY_RETRY_INSUFFICIENT_BALANCE");
  await db.state_insumo_lotes.update(lot.id, { saldo_atual_base: lot.saldo_atual_base - quantity });
  return true;
}

async function reapplyExplicitRejectedOperation(op: Operation, farmId: string) {
  await assertRetryAnimalFarm(op, farmId);
  if (op.death_cancel && !validLocalDeathAgenda(op, await db.state_agenda_itens.get(String(op.record.id)))) {
    throw new Error("OBITO_AGENDA_RETRY_LOCAL_CONFLICT");
  }
  const reserved = isSanitaryStockRetry(op) && await reserveSanitaryStockRetry(op, farmId);
  const localOperation = reserved
    ? { ...op, record: { ...op.record, local_stock_reserved: true } }
    : op;
  await reapplyOpLocal(localOperation);
}

async function recoverRejectedSanitaryOperation(operation: Operation, rejection: Rejection) {
  const { isSanitaryEvidenceOperation, recoverSanitaryFoundation } = await import("./sanitaryFoundationRecovery");
  const sanitaryRetry = isSanitaryEvidenceOperation(operation) && !isSanitaryStockRetry(operation);
  if (sanitaryRetry) {
    const ownership = await (await import("./localReadBoundary")).getCurrentLocalReadOwnership();
    if (ownership.status !== "OWNED") throw new Error("SANITARIO_RECOVERY_OWNERSHIP_REQUIRED");
    await recoverSanitaryFoundation(rejection.fazenda_id);
    const recovered = await db.queue_ops.get(operation.client_op_id);
    if (recovered?.sanitary_receipt) return {sanitaryRetry, recovered: true};
    assertSanitaryRetryContract(operation);
  }
  return {sanitaryRetry, recovered: false};
}

function assertSanitaryRetryContract(operation: Operation) {
  if (operation.record.domain === "sanitario_v2" && operation.record.contract_version !== 3) throw new Error("SANITARIO_CLIENT_CONTRACT_OUTDATED");
  const event = operation.record?.payload?.event;
  if (event?.natureza === "primary_execution" && !event?.source_sanitario_agenda_v2_id)
    throw new Error("SANITARIO_V3_EXECUTION_NOT_ENABLED");
}

export async function retryRejectedOperation(rejection: Rejection) {
  const operation = await db.queue_ops.get(rejection.client_op_id);
  if (!operation) throw new Error("REJECTED_OPERATION_NOT_AVAILABLE");
  if (operation.table === "calf_journey_v1") throw new Error("CALF_JOURNEY_REVIEW_REQUIRED");
  if (operation.reproduction_projection_event_id && operation.table === "animais" && operation.action === "UPDATE") {
    if (operation.blocked_reason === "STATE_REVISION_CONFLICT" || operation.blocked_reason === "REPRODUCTION_PROJECTION_STALE") {
      const { rebaseRejectedBirthProjection } = await import("./reproductionProjectionRecovery");
      return rebaseRejectedBirthProjection(rejection);
    }
    return db.transaction("rw", [db.queue_ops, db.queue_gestures], async () => {
      const current = await db.queue_ops.get(rejection.client_op_id);
      const gesture = await db.queue_gestures.get(rejection.client_tx_id);
      if (!current || !gesture || current.table !== "animais" || current.action !== "UPDATE" || current.reproduction_projection_event_id !== operation.reproduction_projection_event_id || current.client_tx_id !== rejection.client_tx_id || gesture.fazenda_id !== rejection.fazenda_id || current.record.fazenda_id !== rejection.fazenda_id)
        throw new Error("REJECTED_OPERATION_IDENTITY_MISMATCH");
      if (current.sync_state !== "REJECTED") throw new Error("REJECTED_OPERATION_ALREADY_QUEUED");
      if (["STATE_REVISION_CONFLICT", "REPRODUCTION_PROJECTION_STALE"].includes(current.blocked_reason ?? "")) throw new Error("REPRODUCTION_PROJECTION_CONFLICT_REVIEW_REQUIRED");
      await db.queue_ops.update(current.client_op_id, { sync_state: "PENDING", next_attempt_at: undefined, blocked_reason: undefined, retry_count: (current.retry_count ?? 0) + 1 });
      await db.queue_gestures.update(gesture.client_tx_id, { status: "PENDING", sync_result: undefined, completed_at: undefined, retry_count: (gesture.retry_count ?? 0) + 1, last_error: "Retry explícito da projeção do parto" });
      return { clientTxId: gesture.client_tx_id, clientOpId: current.client_op_id };
    });
  }
  if (operation.table === "reproduction_v1" && operation.record.detail?.tipo === "parto" && !operation.record.event?.corrige_evento_id) {
    return db.transaction("rw", [db.queue_ops, db.queue_gestures], async () => {
      const current = await db.queue_ops.get(rejection.client_op_id);
      const gesture = await db.queue_gestures.get(rejection.client_tx_id);
      if (!current || !gesture || current.table !== "reproduction_v1" || current.record.detail?.tipo !== "parto" || current.record.event?.corrige_evento_id || current.client_tx_id !== rejection.client_tx_id || gesture.fazenda_id !== rejection.fazenda_id || current.record.fazenda_id !== rejection.fazenda_id)
        throw new Error("REJECTED_OPERATION_IDENTITY_MISMATCH");
      if (current.sync_state !== "REJECTED" || !["REJECTED", "CONFLICT"].includes(current.reproduction_result?.status ?? ""))
        throw new Error("REJECTED_OPERATION_ALREADY_QUEUED");
      await db.queue_ops.update(current.client_op_id, { sync_state: "PENDING", reproduction_result: undefined, next_attempt_at: undefined, blocked_reason: undefined, retry_count: (current.retry_count ?? 0) + 1 });
      await db.queue_gestures.update(gesture.client_tx_id, { status: "PENDING", sync_result: undefined, completed_at: undefined, retry_count: (gesture.retry_count ?? 0) + 1, last_error: "Retry explícito do parto com identidade preservada" });
      return { clientTxId: gesture.client_tx_id, clientOpId: current.client_op_id };
    });
  }
  const {sanitaryRetry, recovered} = await recoverRejectedSanitaryOperation(operation, rejection);
  if (recovered) return {clientTxId:operation.client_tx_id,clientOpId:operation.client_op_id};
  const isFactualCore = (op: Operation) =>
    op.record.domain === "sanitario_v2" && op.record.command === "apply_factual_core";
  const siblings = await db.queue_ops.where("client_tx_id").equals(operation.client_tx_id).toArray();
  const factualRetry = siblings.some(isFactualCore);

  return db.transaction(
    "rw",
    [db.queue_gestures, db.queue_ops, ...(factualRetry || sanitaryRetry ? [] : getAffectedStores([operation])),
      ...(!factualRetry && !sanitaryRetry && isSanitaryStockRetry(operation) ? [db.state_insumo_lotes] : [])],
    async () => {
      const [currentOperation, gesture] = await Promise.all([
        db.queue_ops.get(operation.client_op_id),
        db.queue_gestures.get(rejection.client_tx_id),
      ]);

      if (!currentOperation || !gesture) {
        throw new Error("REJECTED_OPERATION_NOT_AVAILABLE");
      }
      if (
        currentOperation.client_tx_id !== rejection.client_tx_id ||
        gesture.fazenda_id !== rejection.fazenda_id
      ) {
        throw new Error("REJECTED_OPERATION_IDENTITY_MISMATCH");
      }
      if (
        currentOperation.sync_state !== "REJECTED" &&
        !(
          currentOperation.sync_state === undefined &&
          gesture.status === "REJECTED"
        )
      ) {
        throw new Error("REJECTED_OPERATION_ALREADY_QUEUED");
      }

      // A rejected sanitary fact and its stock companion were never rolled back.
      // Re-arm their original envelopes together; never reapply the local fact/stock.
      const currentSiblings = factualRetry
        ? await db.queue_ops.where("client_tx_id").equals(gesture.client_tx_id).toArray()
        : [currentOperation];
      if (factualRetry && !currentSiblings.some(isFactualCore)) {
        throw new Error("REJECTED_OPERATION_NOT_AVAILABLE");
      }
      const retryOps = currentSiblings.filter(op => op.sync_state === "REJECTED" &&
        (!factualRetry || isFactualCore(op) ||
          (op.table === "state_insumo_movimentacoes" && op.record.tipo === "consumo_sanitario")));
      if (!factualRetry && !sanitaryRetry) {
        await reapplyExplicitRejectedOperation(currentOperation, gesture.fazenda_id);
      }
      for (const retryOp of factualRetry ? retryOps : [currentOperation]) {
        await db.queue_ops.update(retryOp.client_op_id, {
        sync_state: "PENDING",
        retry_count: (retryOp.retry_count ?? 0) + 1,
        next_attempt_at: undefined,
        blocked_reason: undefined,
        });
      }
      await db.queue_gestures.update(gesture.client_tx_id, {
        status: "PENDING",
        sync_result: undefined,
        completed_at: undefined,
        retry_count: (gesture.retry_count ?? 0) + 1,
        last_error: "Retry explícito da operação rejeitada com identidade preservada",
      });

      return {
        clientTxId: gesture.client_tx_id,
        clientOpId: currentOperation.client_op_id,
      };
    },
  );
}
