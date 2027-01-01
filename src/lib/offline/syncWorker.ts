import type { Session } from "@supabase/supabase-js";
import type { Transaction } from "dexie";
import { db } from "./db";
import { draftVersions, packDraftVersions } from "./animalEditDrafts";
import {
  recordGestureDiagnostic,
  recordAcknowledgementIfCommitted,
  recordDrainAttempt,
  recordDrainFailure,
  recordDrainCompletion,
  sanitizeDiagnosticError,
  backlogByFarm,
} from "./syncDiagnostics";
import { isMovementOperation } from "./movement";
import { isCalfJourneyCommandOperation } from "./calfJourneyCommand";
import { recordCalfJourneyResults, reconcileCalfJourneyForFarm } from "./calfJourneyReconciliation";
import { isLotPastureOperation } from "./lotPastureMovement";
import { assessReproductionPredecessors, hasPendingBirthForOperations, isReproductionCommandOperation, selectReproductionReadyOps } from "./reproductionCommand";
import { recordReproductionResults, reconcileReproductionForFarm } from "./reproductionReconciliation";
import { recoverLegacyReproductionGesture } from "./reproductionLegacyRecovery";
import { recordLotPastureResults, reconcileLotPastureForFarm } from "./lotPastureReconciliation";
import {
  recordMovementResults,
  reconcileMovementForFarm,
  hasRejectedMovement,
} from "./movementReconciliation";
import { env } from "@/lib/env";
import { supabase } from "@/lib/supabase";
import type {
  Animal,
  Gesture,
  InsumoMovimentacao,
  Operation,
  Rejection,
  SanitarioSyncV2Command,
  SanitarioSyncV2ResultStatus,
  SyncOperationAuditResult,
  SyncOperationResult,
} from "./types";
import type {
  ReconciliationObligation,
  ReconciliationScope,
} from "./reconciliationTypes";
import {
  getRemoteTableName,
  STANDARD_EVENT_DETAIL_REMOTE_TABLES,
} from "./tableMap";
import { normalizeTableMutationRecord } from "./mutationRecord";
import {
  findTerminalSanitaryPlanningDependencyV2,
  hasPendingSanitaryPlanningDependencyV2,
} from "@/lib/sanitario/agenda/sanitaryPlanningSyncV2";
import {
  isSanitaryEvidenceOperation,
  recoverSanitaryFoundation,
} from "./sanitaryFoundationRecovery";
import { getAffectedStores, reapplyOpLocal, rollbackOpLocal } from "./ops";
import { preservePendingAnimalDeletesAfterRollback } from "./animalDeleteRollback";
import { sortOpsForSync } from "./syncOrder";
import {
  mergeOperationAudit,
  planOperationReconciliation,
  type OperationResultMatch,
  type TerminalBlockedDependencyClassifier,
} from "./syncReconciliation";
import {
  pullDataForFarm,
  pullInitialData,
  pullSanitarioAgendaV2,
  pullSanitarioV2CutoverState,
  DEFAULT_REMOTE_TABLES,
  type PullOptions,
} from "./pull";
import {
  deleteReconciliationObligationIfGenerationMatches,
  listReconciliationObligations,
  upsertReconciliationObligations,
} from "./reconciliationObligations";
import {
  flushPilotMetrics,
  trackPilotMetric,
} from "@/lib/telemetry/pilotMetrics";
import { getActiveFarmId } from "@/lib/storage";
import { getCurrentLocalReadOwnership } from "./localReadBoundary";
import { evaluateLocalOwnership } from "./ownership";
import { revalidateRecoveredFarmForSync } from "./farmAccess";
import { recoverLegacyPhysicalWithdrawal } from "./withdrawalLegacyRecovery";
import { pullReproductionDiagnosisState } from "@/lib/reproduction/remoteSync";
import {
  buildCommercialPurchaseEnvelope,
  isCommercialPurchaseEnvelope,
} from "@/lib/comercial/animalPurchaseSync";
import {
  buildCommercialOperationEnvelope,
  isCommercialOperationEnvelope,
} from "@/lib/comercial/commercialOperationSync";
import { calculateGenericRetryAt, parseRetryAfter } from "./genericRetry";

let intervalId: ReturnType<typeof setInterval> | null = null;
let isTickRunning = false;
let startupRecoveryDone = false;
let initialPullFarmId: string | null = null;
const lotPastureRefreshScheduledAt = new Map<string, number>();
const LOT_PASTURE_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
let isInitialPullRunning = false;
let activeRequestController: AbortController | null = null;

const localActiveGestureLocks = new Set<string>();
export const REQUEST_TIMEOUT_MS = 5_000;

const isPostAckUuid = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

function hasAppliedObservationReceipt(
  op: Operation,
  result: SyncOperationResult,
) {
  return (
    result.status === "APPLIED" &&
    result.op_id === op.client_op_id &&
    (result.client_op_id === undefined ||
      result.client_op_id === op.client_op_id) &&
    !result.operation_identity &&
    !result.domain_op_id &&
    !result.altered
  );
}

function isObservationUpdateApplied(
  op: Operation,
  result: SyncOperationResult,
) {
  return (
    op.table === "animais" &&
    op.action === "UPDATE" &&
    hasAppliedObservationReceipt(op, result) &&
    !op.movement_group &&
    !op.command_digest &&
    !op.domain_op_id
  );
}

function hasObservationOnlyFields(record: Operation["record"]) {
  if (!record || typeof record !== "object" || Array.isArray(record))
    return false;
  const keys = new Set([
    "id",
    "observacoes",
    "fazenda_id",
    "client_id",
    "client_tx_id",
    "client_op_id",
    "client_recorded_at",
  ]);
  return (
    !Object.keys(record).some((key) => !keys.has(key)) &&
    Object.prototype.hasOwnProperty.call(record, "observacoes") &&
    (record.observacoes === null || typeof record.observacoes === "string")
  );
}

function hasObservationIdentity(
  gesture: Gesture,
  op: Operation,
  record: Operation["record"],
) {
  return (
    isPostAckUuid(record.id) &&
    isPostAckUuid(gesture.fazenda_id) &&
    isPostAckUuid(gesture.client_tx_id) &&
    isPostAckUuid(op.client_op_id) &&
    op.client_tx_id === gesture.client_tx_id &&
    record.fazenda_id === gesture.fazenda_id &&
    record.client_tx_id === gesture.client_tx_id &&
    record.client_op_id === op.client_op_id &&
    record.client_id === gesture.client_id
  );
}

function hasObservationClientMetadata(
  gesture: Gesture,
  record: Operation["record"],
) {
  return (
    typeof gesture.client_id === "string" &&
    Boolean(gesture.client_id) &&
    typeof record.client_recorded_at === "string" &&
    Number.isFinite(Date.parse(record.client_recorded_at))
  );
}

// Closed class: a receipt confirms execution, never supplies the state snapshot.
export function selectPostAckAnimalObservation(
  gesture: Gesture,
  ops: readonly Operation[],
  results: readonly SyncOperationResult[],
): string | null {
  if (ops.length !== 1 || results.length !== 1) return null;
  const op = ops[0];
  const result = results[0];
  const record = op.record;
  if (
    !isObservationUpdateApplied(op, result) ||
    !Number.isSafeInteger(op.expected_revision) ||
    op.expected_revision! < 1 ||
    !hasObservationOnlyFields(record) ||
    !hasObservationIdentity(gesture, op, record) ||
    !hasObservationClientMetadata(gesture, record)
  )
    return null;
  return record.id;
}

export async function withGestureLock<T>(
  clientTxId: string,
  fn: (acquired: boolean) => Promise<T>,
): Promise<T> {
  const lockName = `rebanhosync:gesture:${clientTxId}`;

  if (localActiveGestureLocks.has(clientTxId)) {
    return fn(false);
  }

  if (typeof navigator !== "undefined" && navigator?.locks?.request) {
    return new Promise<T>((resolve, reject) => {
      navigator.locks
        .request(lockName, { ifAvailable: true }, async (lock) => {
          if (lock === null) {
            try {
              const res = await fn(false);
              resolve(res);
            } catch (err) {
              reject(err);
            }
            return;
          }

          localActiveGestureLocks.add(clientTxId);
          try {
            const res = await fn(true);
            resolve(res);
          } catch (err) {
            reject(err);
          } finally {
            localActiveGestureLocks.delete(clientTxId);
          }
        })
        .catch(reject);
    });
  }

  localActiveGestureLocks.add(clientTxId);
  try {
    return await fn(true);
  } finally {
    localActiveGestureLocks.delete(clientTxId);
  }
}

export async function isGestureLockActive(
  clientTxId: string,
): Promise<boolean> {
  if (localActiveGestureLocks.has(clientTxId)) {
    return true;
  }

  if (typeof navigator !== "undefined" && navigator?.locks?.request) {
    return new Promise<boolean>((resolve) => {
      navigator.locks
        .request(
          `rebanhosync:gesture:${clientTxId}`,
          { ifAvailable: true },
          async (lock) => {
            if (lock === null) {
              resolve(true);
              return;
            }
            resolve(false);
          },
        )
        .catch(() => resolve(false));
    });
  }

  return false;
}

const WORKER_INTERVAL_MS = 5000;
const MAX_RETRIES = 3;
// Transient server-side 5xx / transport family: recoverable on startup.
const RECOVERABLE_ERROR_MARKERS = [
  "HTTP 500",
  "HTTP 502",
  "HTTP 503",
  "HTTP 504",
  "Failed to fetch",
  "NetworkError",
  "fetch failed",
  "name resolution failed",
  "name resolution failure",
  "aborted",
];
// Authentication/session family: replay only allowed with a usable session.
const AUTH_ERROR_MARKERS = [
  "HTTP 401",
  "Invalid JWT",
  "Unauthorized - invalid JWT",
  "Nao autenticado - sessao expirada",
  "invalid refresh token",
  "refresh_token_not_found",
];
const NETWORK_ERROR_MARKERS = [
  "Failed to fetch",
  "NetworkError",
  "fetch failed",
  "name resolution failed",
  "name resolution failure",
  "aborted",
];

class HttpSyncError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfterAt?: number,
  ) {
    super(message);
    this.name = "HttpSyncError";
  }
}
const AGENDA_ALREADY_COMPLETED_REASON = "agenda_already_completed_by_event";
const SANITARIO_AGENDA_CLOSURE_CONFLICT_REASON =
  "sanitario_agenda_closure_already_exists";
const SANITARIO_AGENDA_V2_REMOTE_TABLES = new Set([
  "sanitario_agenda_v2",
  "sanitario_agenda_animais_v2",
  "sanitario_agenda_closures_v2",
]);
const SANITARIO_CANONICAL_STATUSES = new Set<SanitarioSyncV2ResultStatus>([
  "APPLIED",
  "RETRYABLE",
  "REJECTED",
  "CONFLICT",
  "BLOCKED_DEPENDENCY",
]);
const SYNCED_REPRODUCTION_TYPES = new Set(["diagnostico", "parto", "aborto"]);
const SANITARIO_RETRY_BASE_MS = 5_000;
const SANITARIO_RETRY_MAX_MS = 5 * 60_000;

// F24.2C3B — durable reconciliation obligations.
// Derivação compartilhada entre a obrigação persistida no ACK boundary e os
// pulls executados depois, para impedir divergência entre ambos.
interface ReconciliationRequirementInput {
  fazendaId: string;
  factualTables?: readonly string[];
  reproduction?: boolean;
  agendaV2?: boolean;
  sanitarioV2?: boolean;
}

interface ReconciliationRequirement {
  fazendaId: string;
  scope: ReconciliationScope;
  tables?: string[];
}

function deriveReconciliationRequirements(
  input: ReconciliationRequirementInput,
): ReconciliationRequirement[] {
  const requirements: ReconciliationRequirement[] = [];
  if (input.factualTables && input.factualTables.length > 0) {
    requirements.push({
      fazendaId: input.fazendaId,
      scope: "factual",
      tables: Array.from(new Set(input.factualTables)),
    });
  }
  if (input.reproduction) {
    requirements.push({ fazendaId: input.fazendaId, scope: "reproduction" });
  }
  if (input.agendaV2) {
    requirements.push({ fazendaId: input.fazendaId, scope: "agenda-v2" });
  }
  if (input.sanitarioV2) {
    requirements.push({ fazendaId: input.fazendaId, scope: "sanitario-v2" });
  }
  return requirements;
}

async function loadSyncingGestureAndPersistRequirements(
  clientTxId: string,
  requirements: ReconciliationRequirement[],
  clientOpIds: string[],
): Promise<Gesture | undefined> {
  const current = await db.queue_gestures.get(clientTxId);
  if (!current || current.status !== "SYNCING") {
    return undefined;
  }
  if (requirements.length > 0) {
    await upsertReconciliationObligations(
      requirements.map((entry) => ({
        ...entry,
        origins: [{ client_tx_id: clientTxId, client_op_ids: clientOpIds }],
      })),
    );
  }
  return current;
}

// Decisão pura de scopes para resultados canônicos sanitário v2 (caminho P4).
// Reutilizada tanto pela persistência da obrigação quanto pela reconciliação
// de fato, para que a obrigação reflita exatamente o pull que seria executado.
function isSanitarioAgendaCutoverRequired(
  command: SanitarioSyncV2Command | undefined,
  canonical: Record<string, unknown>,
): boolean {
  return (
    command === "create_agenda" ||
    command === "replace_agenda_animals" ||
    command === "death_participant" ||
    command === "close_agenda" ||
    command === "reschedule_agenda" ||
    typeof canonical.agenda_id === "string" ||
    typeof canonical.closure_id === "string"
  );
}

function isSanitarioFactualCutoverRequired(
  command: SanitarioSyncV2Command | undefined,
  canonical: Record<string, unknown>,
): boolean {
  return (
    command === "apply_factual_core" || typeof canonical.evento_id === "string"
  );
}

function isUnresolvedSanitarioConflict(
  result: SyncOperationResult & { status: SanitarioSyncV2ResultStatus },
  command: SanitarioSyncV2Command | undefined,
  hasAgendaEntity: boolean,
  hasFactualEntity: boolean,
): boolean {
  return (
    result.status === "CONFLICT" &&
    !hasAgendaEntity &&
    !hasFactualEntity &&
    (!result.canonical_entity_id || !command)
  );
}

function deriveSanitarioV2CutoverRequired(
  matched: Array<{
    op: Operation;
    result: SyncOperationResult & { status: SanitarioSyncV2ResultStatus };
  }>,
): boolean {
  return matched.some(({ op, result }) => {
    const command = readSanitarioCommand(op, result);
    if (result.status !== "APPLIED" && result.status !== "CONFLICT" &&
        !(command === "death_participant" && result.status === "REJECTED")) {
      return false;
    }
    const canonical = isRecord(result.canonical_result)
      ? result.canonical_result
      : {};
    const hasAgendaEntity =
      typeof canonical.agenda_id === "string" ||
      typeof canonical.closure_id === "string";
    const hasFactualEntity = typeof canonical.evento_id === "string";

    return (
      isSanitarioAgendaCutoverRequired(command, canonical) ||
      isSanitarioFactualCutoverRequired(command, canonical) ||
      isUnresolvedSanitarioConflict(
        result,
        command,
        hasAgendaEntity,
        hasFactualEntity,
      )
    );
  });
}

interface SyncBatchResponse {
  results: SyncOperationResult[];
}

export const startSyncWorker = () => {
  if (intervalId) return;

  if (import.meta.env.DEV) {
    console.debug("[sync-worker] Starting sync worker");
  }
  void runOwnedSyncWork();

  if (!onlineWakeUpListener && typeof window !== "undefined") {
    onlineWakeUpListener = () => {
      wakeUpDurableSyncWork();
    };
    window.addEventListener("online", onlineWakeUpListener);
  }

  intervalId = setInterval(async () => {
    if (isTickRunning) return;
    isTickRunning = true;

    try {
      if (!(await runOwnedSyncWork())) return;

      const activeFarm = getActiveFarmId();
      if (activeFarm && Date.now() - (lotPastureRefreshScheduledAt.get(activeFarm) ?? 0) >= LOT_PASTURE_REFRESH_INTERVAL_MS) {
        await upsertReconciliationObligations([{ fazendaId: activeFarm, scope: "lot-pasture-current" }]);
        lotPastureRefreshScheduledAt.set(activeFarm, Date.now());
      }

      const pending = await db.queue_gestures
        .where("status")
        .equals("PENDING")
        .sortBy("created_at");

      for (const gesture of pending) {
        try {
          await processGesture(gesture);
        } catch (e: unknown) {
          const error = e instanceof Error ? e : new Error(String(e));
          console.error("[sync-worker] Error processing gesture:", error);

          await db.transaction("rw", [db.queue_gestures], async () => {
            const current = await db.queue_gestures.get(gesture.client_tx_id);
            if (
              !current ||
              current.status === "DONE" ||
              current.status === "REJECTED"
            ) {
              return;
            }
            if (current.status !== "SYNCING") {
              return;
            }
            await db.queue_gestures.update(gesture.client_tx_id, {
              status: "ERROR",
              sync_result: "ERROR",
              completed_at: new Date().toISOString(),
              last_error: error.message,
            });
          });
        }
      }

      // Flush pilot metrics (non-blocking)
      try {
        for (const backlog of backlogByFarm(pending)) {
          await trackPilotMetric({
            fazendaId: backlog.fazendaId,
            eventName: "sync_backlog",
            status: "info",
            quantity: backlog.quantity,
          });
        }
        await flushPilotMetrics();
      } catch (e) {
        console.warn("[sync-worker] telemetry flush error", e);
      }

      // F24.2C3B: drena obrigacoes de reconciliacao apos o processamento da
      // fila de escrita, sem bloquear push novo.
      await drainReconciliationObligations(getActiveFarmId());
    } catch (e: unknown) {
      const error = e instanceof Error ? e : new Error(String(e));
      console.error("[sync-worker] Worker tick failed:", error.message);
    } finally {
      isTickRunning = false;
    }
  }, WORKER_INTERVAL_MS);
};

export const stopSyncWorker = () => {
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
  }

  if (onlineWakeUpListener && typeof window !== "undefined") {
    window.removeEventListener("online", onlineWakeUpListener);
    onlineWakeUpListener = null;
  }

  isTickRunning = false;
  startupRecoveryDone = false;
  activeRequestController?.abort();
  activeRequestController = null;
  localActiveGestureLocks.clear();
};

export async function runInitialOfflinePullForActiveFarmOnce() {
  const ownership = await getCurrentLocalReadOwnership();
  if (ownership.status !== "OWNED") return;

  const activeFarmId = getActiveFarmId();
  if (
    !activeFarmId ||
    initialPullFarmId === activeFarmId ||
    isInitialPullRunning
  ) {
    return;
  }

  isInitialPullRunning = true;
  try {
    await recoverSanitaryFoundation(activeFarmId);
    await pullInitialData(activeFarmId);
    await pullReproductionDiagnosisState(activeFarmId);
    initialPullFarmId = activeFarmId;
    lotPastureRefreshScheduledAt.set(activeFarmId, Date.now());
  } catch (e: unknown) {
    const error = e instanceof Error ? e : new Error(String(e));
    console.warn("[sync-worker] Initial offline pull failed:", error.message);
  } finally {
    isInitialPullRunning = false;
  }
}

// F24.2C3B — drain de obrigacoes duraveis de reconciliacao.
const RECONCILIATION_DRAIN_LOCK_NAME = "rebanhosync:reconciliation-drain";
let isReconciliationDrainRunning = false;
let onlineWakeUpListener: (() => void) | null = null;

// Lock global de drain: um dreno por processo; correctness nao depende dele
// (pulls idempotentes + conditional delete por generation_id).
async function withReconciliationDrainLock<T>(
  fn: (acquired: boolean) => Promise<T>,
): Promise<T> {
  if (typeof navigator !== "undefined" && navigator?.locks?.request) {
    return new Promise<T>((resolve, reject) => {
      navigator.locks
        .request(
          RECONCILIATION_DRAIN_LOCK_NAME,
          { ifAvailable: true },
          async (lock) => {
            if (lock === null) {
              try {
                resolve(await fn(false));
              } catch (err) {
                reject(err);
              }
              return;
            }
            try {
              resolve(await fn(true));
            } catch (err) {
              reject(err);
            }
          },
        )
        .catch(reject);
    });
  }
  return fn(true);
}

function getReconciliationPullMode(fazendaId: string) {
  return getActiveFarmId() === fazendaId ? "replace" : "merge";
}

function unconfirmedSanitaryInventoryReservations(movements: InsumoMovimentacao[], confirmed: Set<unknown>) {
  const reserved = new Map<string, number>();
  for (const local of movements) {
    if (local.tipo !== "consumo_sanitario" || local.deleted_at || confirmed.has(local.client_op_id)) continue;
    if (!Number.isFinite(local.quantidade_base) || local.quantidade_base <= 0)
      throw new Error("SANITARIO_INVENTORY_PENDING_QUANTITY_INVALID");
    reserved.set(local.insumo_lote_id, (reserved.get(local.insumo_lote_id) ?? 0) + local.quantidade_base);
  }
  return reserved;
}

function sanitaryInventoryReservationReconciliation(fazendaId: string): NonNullable<PullOptions["reconciliation"]> {
  return {
    stores: ["state_insumo_movimentacoes"],
    select: async (results) => {
      const confirmed = new Set((results.insumo_movimentacoes ?? []).filter(isRecord).map(row => row.client_op_id));
      // A concurrent ACK can remove its queue row after the HTTP snapshot.
      // Persisted local movements survive ACK; use those effects, not queue presence.
      // Terminal reservations are rebased in the shared farm pull transaction.
      for (const op of await db.queue_ops.toArray()) {
        if (op.sync_state === "REJECTED") confirmed.add(op.client_op_id);
      }
      const reserved = unconfirmedSanitaryInventoryReservations(
        await db.state_insumo_movimentacoes.where("fazenda_id").equals(fazendaId).toArray(), confirmed);
      for (const lot of (results.insumo_lotes ?? []).filter(isRecord)) {
        const quantity = reserved.get(String(lot.id)) ?? 0;
        lot.saldo_atual_base = Math.max(0, Number(lot.saldo_atual_base) - quantity);
      }
      return new Set<string>();
    },
    complete: async () => {},
  };
}

async function pullFactualReconciliation(obligation: ReconciliationObligation) {
  const tables = obligation.tables?.length ? obligation.tables : DEFAULT_REMOTE_TABLES;
  const inventory = tables.includes("insumo_movimentacoes") && tables.includes("insumo_lotes");
  await pullDataForFarm(obligation.fazenda_id,
    inventory ? ["insumo_movimentacoes", ...tables.filter(table => table !== "insumo_movimentacoes")] : tables,
    { mode: getReconciliationPullMode(obligation.fazenda_id),
      ...(inventory ? { reconciliation: sanitaryInventoryReservationReconciliation(obligation.fazenda_id) } : {}) });
}

async function executeReconciliationForScope(
  obligation: ReconciliationObligation,
) {
  const fazendaId = obligation.fazenda_id;
  switch (obligation.scope) {
    case "movement-v1":
      await reconcileMovementForFarm(fazendaId);
      return;
    case "lot-pasture-v1":
      await reconcileLotPastureForFarm(fazendaId);
      return;
    case "reproduction-v1":
      await reconcileReproductionForFarm(fazendaId);
      return;
    case "calf-journey-v1":
      await reconcileCalfJourneyForFarm(fazendaId);
      return;
    case "lot-pasture-current":
      await pullDataForFarm(fazendaId, ["lotes", "pasto_ocupacoes", "eventos", "eventos_movimentacao"], {
        mode: "merge", validateContext: () => getActiveFarmId() === fazendaId,
      });
      return;
    case "factual":
      await pullFactualReconciliation(obligation);
      return;
    case "reproduction":
      await pullReproductionDiagnosisState(fazendaId);
      return;
    case "agenda-v2":
      await pullSanitarioAgendaV2(fazendaId);
      return;
    case "sanitario-v2":
      return executeSanitaryReconciliation(fazendaId);
  }
}

async function executeSanitaryReconciliation(fazendaId: string): Promise<void> {
  try {
    await pullSanitarioV2CutoverState(fazendaId);
  } catch (error) {
    if (error instanceof Error && error.message === "SANITARIO_CONFLICT_RECONCILIATION_PENDING_OPERATION")
      await recoverSanitaryMissingAgendaDependencies(fazendaId);
    throw error;
  }
  if (await recoverSanitaryMissingAgendaDependencies(fazendaId))
    throw new Error("SANITARIO_AGENDA_DEPENDENCY_RECONCILIATION_PENDING");
  await recoverBlockedSanitarioV2Operations("reconciliation_drain");
}

export async function drainReconciliationObligations(fazendaId: string | null) {
  if (!fazendaId || isReconciliationDrainRunning) return;
  const ownership = await getCurrentLocalReadOwnership();
  if (ownership.status !== "OWNED") return;
  if (isReconciliationDrainRunning) return;

  isReconciliationDrainRunning = true;
  try {
    await withReconciliationDrainLock(async (acquired) => {
      if (!acquired) return;

      const obligations = await listReconciliationObligations(fazendaId);
      for (const obligation of obligations) {
        await recordDrainAttempt(obligation);
        try {
          await executeReconciliationForScope(obligation);
          await recordDrainCompletion(obligation);
          await deleteReconciliationObligationIfGenerationMatches(
            obligation.key,
            obligation.generation_id,
          );
        } catch (e: unknown) {
          await recordDrainFailure(obligation, e);
          const error = sanitizeDiagnosticError(e);
          console.warn(
            `[sync-worker] reconciliation drain failed for ${obligation.key}:`,
            error.code,
            error.message,
          );
        }
      }
    });
  } finally {
    isReconciliationDrainRunning = false;
  }
}

function isUnchangedReconnectRetry(
  current: Gesture | undefined,
  expected: Gesture,
): boolean {
  return (
    current?.status === "PENDING" &&
    current.next_attempt_at === expected.next_attempt_at &&
    current.last_error === expected.last_error &&
    current.retry_count === expected.retry_count &&
    current.fazenda_id === expected.fazenda_id &&
    current.client_id === expected.client_id &&
    current.created_at === expected.created_at
  );
}

async function accelerateNetworkRetryIfUnchanged(
  gesture: Gesture,
  ownerUserId: string,
  isSessionChanged: () => boolean,
  cancelled: Error,
): Promise<boolean> {
  // Session/refresh waits stay outside the IndexedDB transaction.
  const currentOwnership = await getCurrentLocalReadOwnership();
  if (
    isSessionChanged() ||
    currentOwnership.status !== "OWNED" ||
    currentOwnership.currentUserId !== ownerUserId
  )
    return false;

  await db.transaction(
    "rw",
    [db.queue_gestures, db.local_ownership],
    async () => {
      const persistedOwnership = await evaluateLocalOwnership(ownerUserId);
      if (isSessionChanged() || persistedOwnership.status !== "OWNED") return;
      const current = await db.queue_gestures.get(gesture.client_tx_id);
      // A stale reconnect must not erase a newer attempt's backoff or touch
      // a gesture already claimed/settled by another worker.
      if (isSessionChanged() || !isUnchangedReconnectRetry(current, gesture))
        return;

      await db.queue_gestures.update(gesture.client_tx_id, {
        next_attempt_at: undefined,
      });
      if (isSessionChanged()) throw cancelled;
    },
  );
  return true;
}

async function accelerateNetworkRetriesOnReconnect() {
  const ownership = await getCurrentLocalReadOwnership();
  if (ownership.status !== "OWNED" || !ownership.currentUserId) return;
  const ownerUserId = ownership.currentUserId;
  let sessionChanged = false;
  const cancelled = new Error("Reconnect auth context changed");
  const authSubscription = supabase.auth.onAuthStateChange?.(
    (_event, session) => {
      if (session?.user.id !== ownerUserId) sessionChanged = true;
    },
  )?.data.subscription;

  try {
    const pending = await db.queue_gestures
      .where("status")
      .equals("PENDING")
      .toArray();

    for (const gesture of pending) {
      if (!gesture.next_attempt_at || !isNetworkSyncError(gesture.last_error))
        continue;
      if (
        !(await accelerateNetworkRetryIfUnchanged(
          gesture,
          ownerUserId,
          () => sessionChanged,
          cancelled,
        ))
      )
        return;
    }
  } catch (error) {
    if (error !== cancelled) throw error;
  } finally {
    authSubscription?.unsubscribe();
  }
}

async function wakeUpDurableSyncWork() {
  if (!(await runOwnedSyncWork())) return;

  // Startup recovery is intentionally one-shot, while an explicit reconnect
  // must re-open legacy transport failures without requiring an app reload.
  await recoverErroredGesturesOnce();
  await accelerateNetworkRetriesOnReconnect();

  const pending = await db.queue_gestures
    .where("status")
    .equals("PENDING")
    .sortBy("created_at");
  for (const gesture of pending) {
    if (isGestureReadyForSync(gesture)) {
      await processGesture(gesture);
    }
  }
  const farm = getActiveFarmId();
  if (farm) {
    // A peer may have changed stock while this device had no pending writes.
    // Merge with any factual ACK atomically so neither refresh loses tables.
    await db.transaction("rw", db.sync_reconcile_obligations, () =>
      upsertReconciliationObligations([
        { fazendaId: farm, scope: "lot-pasture-current" },
        {
          fazendaId: farm,
          scope: "factual",
          tables: ["insumos", "insumo_apresentacoes", "insumo_lotes", "insumo_movimentacoes"],
        },
      ]),
    );
    lotPastureRefreshScheduledAt.set(farm, Date.now());
    await drainReconciliationObligations(farm);
  }
}

function isRecoverableSyncError(errorMessage?: string): boolean {
  if (!errorMessage) return false;
  const normalizedMessage = errorMessage.toLowerCase();
  return RECOVERABLE_ERROR_MARKERS.some((marker) =>
    normalizedMessage.includes(marker.toLowerCase()),
  );
}

function isNetworkSyncError(errorMessage?: string): boolean {
  if (!errorMessage) return false;
  const normalizedMessage = errorMessage.toLowerCase();
  return NETWORK_ERROR_MARKERS.some((marker) =>
    normalizedMessage.includes(marker.toLowerCase()),
  );
}

function isTransientSyncError(error: Error): boolean {
  if (error instanceof HttpSyncError) {
    return (
      error.status === 429 ||
      error.status === 500 ||
      error.status === 502 ||
      error.status === 503 ||
      error.status === 504
    );
  }
  return error.name === "AbortError" || isRecoverableSyncError(error.message);
}

function isGestureReadyForSync(gesture: Gesture, nowMs = Date.now()) {
  if (!gesture.next_attempt_at) return true;
  const nextAttemptAt = Date.parse(gesture.next_attempt_at);
  return !Number.isFinite(nextAttemptAt) || nextAttemptAt <= nowMs;
}

function isAuthSyncError(errorMessage?: string): boolean {
  if (!errorMessage) return false;
  const normalizedMessage = errorMessage.toLowerCase();
  return AUTH_ERROR_MARKERS.some((marker) =>
    normalizedMessage.includes(marker.toLowerCase()),
  );
}

function isNonRetryableSyncError(errorMessage?: string): boolean {
  if (!errorMessage) return false;
  const normalizedMessage = errorMessage.toLowerCase();
  return (
    normalizedMessage.includes("http 403") ||
    normalizedMessage.includes("forbidden - no access to this farm")
  );
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function referencesLocalAgenda(value: unknown, agendaId: string): boolean {
  if (value === agendaId) return true;
  if (Array.isArray(value)) return value.some(entry => referencesLocalAgenda(entry, agendaId));
  return isRecord(value) && Object.values(value).some(entry => referencesLocalAgenda(entry, agendaId));
}

function isSanitarioCanonicalResult(
  result: SyncOperationResult,
  knownSanitarioOpIds: ReadonlySet<string>,
): result is SyncOperationResult & { status: SanitarioSyncV2ResultStatus } {
  if (
    !SANITARIO_CANONICAL_STATUSES.has(
      result.status as SanitarioSyncV2ResultStatus,
    )
  ) {
    return false;
  }

  if (knownSanitarioOpIds.has(result.op_id)) return true;

  return (
    typeof result.client_op_id === "string" &&
    typeof result.domain_op_id === "string" &&
    (typeof result.canonical_entity_id === "string" ||
      typeof result.canonical_status === "string" ||
      isRecord(result.canonical_result))
  );
}

function readSanitarioCommand(
  op: Operation,
  result: SyncOperationResult,
): SanitarioSyncV2Command | undefined {
  const record = isRecord(op.record) ? op.record : {};
  const canonical = isRecord(result.canonical_result)
    ? result.canonical_result
    : {};
  const candidate = record.command ?? canonical.command;

  const commands: readonly string[] = [
    "manage_agenda",
    "create_agenda",
    "replace_agenda_animals",
    "apply_factual_core",
    "death_participant",
    "close_agenda",
    "reschedule_agenda",
  ];
  return commands.includes(candidate as string)
    ? (candidate as SanitarioSyncV2Command)
    : undefined;
}

type QueueOperationUpdate = Partial<
  Pick<
    Operation,
    | "domain_op_id"
    | "sync_state"
    | "retry_count"
    | "next_attempt_at"
    | "blocked_reason"
  >
>;

function getSanitarioRetryUpdate(
  op: Operation,
  nowMs: number,
  reason: string,
): QueueOperationUpdate {
  const retryCount = (op.retry_count ?? 0) + 1;
  const backoffMs = Math.min(
    SANITARIO_RETRY_BASE_MS * 2 ** Math.min(retryCount - 1, 8),
    SANITARIO_RETRY_MAX_MS,
  );

  return {
    domain_op_id: op.domain_op_id,
    sync_state: "RETRYABLE" as const,
    retry_count: retryCount,
    next_attempt_at: new Date(nowMs + backoffMs).toISOString(),
    blocked_reason: reason,
  };
}

function isOperationReadyForSync(op: Operation, nowMs = Date.now()) {
  if (op.sync_state === "RECONCILE") return false;
  if (op.sync_state === "BLOCKED_DEPENDENCY") return false;
  if (!op.next_attempt_at) return true;

  const nextAttemptAt = Date.parse(op.next_attempt_at);
  return !Number.isFinite(nextAttemptAt) || nextAttemptAt <= nowMs;
}

function buildMinimalRejectionPayload(result: SyncOperationResult) {
  return {
    status: result.status,
    ...(result.domain_op_id ? { domain_op_id: result.domain_op_id } : {}),
    ...(result.canonical_entity_id
      ? { canonical_entity_id: result.canonical_entity_id }
      : {}),
    ...(typeof result.current_revision === "number"
      ? { current_revision: result.current_revision }
      : {}),
    ...(result.canonical_status
      ? { canonical_status: result.canonical_status }
      : {}),
  };
}

async function reconcileSanitarioV2Results(
  fazendaId: string,
  matched: Array<{
    op: Operation;
    result: SyncOperationResult & { status: SanitarioSyncV2ResultStatus };
  }>,
) {
  const cutoverRequired = deriveSanitarioV2CutoverRequired(matched);

  if (cutoverRequired) {
    try {
      await pullSanitarioV2CutoverState(fazendaId);
      const justBlocked = new Set(
        matched
          .filter(({ result }) => result.status === "BLOCKED_DEPENDENCY")
          .map(({ op }) => op.client_op_id),
      );
      await recoverBlockedSanitarioV2Operations(
        "reconcile_completed",
        justBlocked,
      );
    } catch (error) {
      console.warn(
        "[sync-worker] sanitario v2 ordered reconcile failed:",
        error,
      );
    }
  }
}

async function processSanitarioCanonicalResults(
  gesture: Gesture,
  sentOps: Operation[],
  results: SyncOperationResult[],
) {
  const sanitarioOpIds = new Set(
    sentOps
      .filter(
        (op) =>
          isRecord(op.record) && op.record.domain === "sanitario_v2",
      )
      .map((op) => op.client_op_id),
  );
  const canonicalResults = results.filter((result) =>
    isSanitarioCanonicalResult(result, sanitarioOpIds),
  );
  const deathFact = sentOps.find((op) => op.table === "eventos" && op.action === "INSERT" && op.record.dominio === "obito");
  const deathStateOps = new Set(sentOps.filter((op) => op.table === "animais" && op.action === "UPDATE" &&
    op.record.status === "morto" && (op.death_state?.animal_id === op.record.id ||
      (deathFact && op.record.id === deathFact.record.animal_id))).map(op => op.client_op_id));
  if (canonicalResults.length === 0 && !deathFact && !sentOps.some((op) => op.death_cancel) && !deathStateOps.size) return false;

  const nowMs = Date.now();
  const recordedAt = new Date(nowMs).toISOString();
  const deleteIds = new Set<string>();
  const matchedOpIds = new Set<string>();
  const audits: SyncOperationAuditResult[] = [];
  const rejections: Rejection[] = [];
  const matchedForReconcile: Array<{
    op: Operation;
    result: SyncOperationResult & { status: SanitarioSyncV2ResultStatus };
  }> = [];
  const operationUpdates = new Map<string, QueueOperationUpdate>();
  const rejectedInventoryProjections: Operation[] = [];
  const rejectedDeathCancellations: Operation[] = [];
  const conflictingAgendaCreates: Array<{ op: Operation; reason: string }> = [];
  const deathReconcileOps = sentOps.filter((op) =>
    (op.death_cancel || deathStateOps.has(op.client_op_id)) &&
    results.some((result) => result.op_id === op.client_op_id && ["APPLIED", "APPLIED_ALTERED", "REJECTED", "CONFLICT"].includes(result.status)),
  );
  let terminalRejection = false;

  for (const result of canonicalResults) {
    const resultOpId = typeof result.op_id === "string" ? result.op_id : "";
    const identifiersDiverge =
      typeof result.client_op_id === "string" &&
      result.client_op_id !== resultOpId;
    const op = identifiersDiverge
      ? undefined
      : sentOps.find((candidate) => candidate.client_op_id === resultOpId);
    const command = op ? readSanitarioCommand(op, result) : undefined;

    audits.push({
      ...result,
      op_id: resultOpId,
      matched: Boolean(op),
      recorded_at: recordedAt,
      command,
      local_reason_code: op
        ? undefined
        : identifiersDiverge
          ? "SYNC_RESULT_ID_MISMATCH"
          : "SYNC_RESULT_OP_NOT_FOUND",
    });

    if (!op) {
      console.warn("[sync-worker] Ignoring unmatched sanitario v2 result", {
        op_id: resultOpId,
        client_op_id: result.client_op_id,
        domain_op_id: result.domain_op_id,
        status: result.status,
      });
      continue;
    }

    matchedOpIds.add(op.client_op_id);
    matchedForReconcile.push({ op, result });

    if (result.status === "APPLIED") {
      deleteIds.add(op.client_op_id);
      continue;
    }

    if (result.status === "RETRYABLE") {
      operationUpdates.set(op.client_op_id, {
        ...getSanitarioRetryUpdate(
          {
            ...op,
            domain_op_id: result.domain_op_id ?? op.domain_op_id,
          },
          nowMs,
          result.reason_code ?? "SANITARIO_SYNC_V2_RETRYABLE",
        ),
        domain_op_id: result.domain_op_id ?? op.domain_op_id,
      });
      continue;
    }

    const terminalDependency = result.status === "BLOCKED_DEPENDENCY" && result.retryable !== true
      ? findTerminalSanitaryPlanningDependencyV2(op, sentOps, canonicalResults)
      : undefined;
    if (result.status === "BLOCKED_DEPENDENCY" && !terminalDependency) {
      operationUpdates.set(op.client_op_id, {
        domain_op_id: result.domain_op_id ?? op.domain_op_id,
        sync_state: "BLOCKED_DEPENDENCY",
        next_attempt_at: undefined,
        blocked_reason:
          result.reason_code ?? "SANITARIO_SYNC_V2_DEPENDENCY_UNAVAILABLE",
      });
      continue;
    }

    terminalRejection = true;
    if (command === "create_agenda" && ((result.status === "CONFLICT" && result.reason_code === "SANITARIO_OPEN_OBLIGATION_CONFLICT") || (result.status === "REJECTED" && result.reason_code === "SANITARIO_CONTEXTUAL_JUNE_NOT_ENABLED"))) conflictingAgendaCreates.push({ op, reason: result.reason_code });
    if (terminalDependency) audits[audits.length - 1].local_reason_code = "SYNC_DEPENDENCY_TERMINAL";
    if (isSanitaryEvidenceOperation(op)) {
      // Keep the immutable envelope for an explicit, identity-preserving retry.
      operationUpdates.set(op.client_op_id, {
        sync_state: "REJECTED",
        next_attempt_at: undefined,
        blocked_reason:
          result.reason_code ?? `SANITARIO_SYNC_V2_${result.status}`,
      });
    } else {
      deleteIds.add(op.client_op_id);
    }
    rejections.push({
      client_tx_id: gesture.client_tx_id,
      client_op_id: op.client_op_id,
      fazenda_id: gesture.fazenda_id,
      table: op.table,
      action: op.action,
      reason_code: result.reason_code ?? `SANITARIO_SYNC_V2_${result.status}`,
      reason_message:
        result.reason_message ?? `sanitario_v2 result: ${result.status}`,
      domain_op_id: result.domain_op_id,
      result_status: result.status === "BLOCKED_DEPENDENCY" ? "REJECTED" : result.status,
      current_revision: result.current_revision,
      canonical_status: result.canonical_status,
      canonical_entity_id: result.canonical_entity_id,
      payload: { ...buildMinimalRejectionPayload(result), ...(terminalDependency ? { terminal_dependency_client_op_id: terminalDependency } : {}) },
      created_at: recordedAt,
    });
  }

  for (const op of sentOps) {
    if (!sanitarioOpIds.has(op.client_op_id)) {
      const result = results.find((entry) => entry.op_id === op.client_op_id);
      if (
        result?.status === "APPLIED" ||
        result?.status === "APPLIED_ALTERED"
      ) {
        deleteIds.add(op.client_op_id);
      } else if (
        result?.status === "REJECTED" ||
        result?.status === "CONFLICT"
      ) {
        // A terminal companion result cannot become an endless retry after
        // its factual parent is rejected. Keep the local fact and audit both.
        terminalRejection = true;
        const rejectedFactualParent = matchedForReconcile.some(({op: parent, result: parentResult}) =>
          readSanitarioCommand(parent, parentResult) === "apply_factual_core" &&
          ["REJECTED", "CONFLICT"].includes(parentResult.status));
        const appliedInventoryParent = op.table === "state_insumo_movimentacoes" && op.action === "INSERT" &&
          op.record.tipo === "consumo_sanitario" && matchedForReconcile.some(({ op: parent, result: parentResult }) =>
            readSanitarioCommand(parent, parentResult) === "apply_factual_core" && parentResult.status === "APPLIED" &&
            isRecord(parent.record.payload) && isRecord(parent.record.payload.event) &&
            parent.record.payload.event.id === op.record.source_evento_id);
        if (appliedInventoryParent) rejectedInventoryProjections.push(op);
        if (op.death_cancel) rejectedDeathCancellations.push(op);
        const deathFactualOperation = op.client_op_id === deathFact?.client_op_id || deathStateOps.has(op.client_op_id);
        if (rejectedFactualParent || appliedInventoryParent || op.death_cancel || deathFactualOperation) {
          operationUpdates.set(op.client_op_id, {
            sync_state: "REJECTED",
            next_attempt_at: undefined,
            blocked_reason: result.reason_code ?? `SYNC_MIXED_${result.status}`,
          });
        } else {
          deleteIds.add(op.client_op_id);
        }
        audits.push({ ...result, matched: true, recorded_at: recordedAt });
        rejections.push({
          client_tx_id: gesture.client_tx_id,
          client_op_id: op.client_op_id,
          fazenda_id: gesture.fazenda_id,
          table: op.table,
          action: op.action,
          reason_code: result.reason_code ?? `SYNC_MIXED_${result.status}`,
          reason_message:
            result.reason_message ?? "Companion operation rejected",
          domain_op_id: result.domain_op_id ?? op.domain_op_id,
          result_status: result.status,
          payload: buildMinimalRejectionPayload(result),
          created_at: recordedAt,
        });
      } else if (result?.status === "BLOCKED_DEPENDENCY") {
        operationUpdates.set(op.client_op_id, {
          sync_state: "BLOCKED_DEPENDENCY",
          next_attempt_at: undefined,
          blocked_reason:
            result.reason_code ??
            "SANITARIO_FOUNDATION_COMPANION_REQUIRES_RECONCILIATION",
        });
      } else {
        operationUpdates.set(
          op.client_op_id,
          getSanitarioRetryUpdate(
            op,
            nowMs,
            result?.reason_code ?? "SYNC_MIXED_RESULT_NOT_APPLIED",
          ),
        );
      }
      continue;
    }
    if (matchedOpIds.has(op.client_op_id)) continue;

    operationUpdates.set(
      op.client_op_id,
      getSanitarioRetryUpdate(op, nowMs, "SYNC_RESULT_MISSING"),
    );
  }

  const sanitarioV2CutoverRequired =
    deriveSanitarioV2CutoverRequired(matchedForReconcile);
  const missingAgendaDependency = matchedForReconcile.some(({ op, result }) =>
    op.table === "sanitario_v2" && op.record?.domain === "sanitario_v2" &&
    op.record.contract_version === 3 && op.record.command === "reschedule_agenda" &&
    result.status === "BLOCKED_DEPENDENCY" && result.reason_code === "SANITARIO_AGENDA_NOT_FOUND" &&
    operationUpdates.get(op.client_op_id)?.sync_state === "BLOCKED_DEPENDENCY",
  );

  let ackCommitted = false;
  await db.transaction(
    "rw",
    [
      db.queue_gestures,
      db.queue_ops,
      db.queue_rejections,
      db.sync_reconcile_obligations,
      ...getAffectedStores([...rejectedInventoryProjections, ...rejectedDeathCancellations]),
      db.event_eventos,
      db.event_eventos_sanitario,
      db.ops_sanitario_agenda_v2,
      db.ops_sanitario_agenda_animais_v2,
    ],
    // fallow-ignore-next-line complexity
    async () => {
      const current = await db.queue_gestures.get(gesture.client_tx_id);
      if (!current || current.status !== "SYNCING") {
        return;
      }

      for (const { op, result } of matchedForReconcile) {
        const envelope = isRecord(op.record) ? op.record : {};
        const payload = isRecord(envelope.payload) ? envelope.payload : {};
        const event = isRecord(payload.event) ? payload.event : {};
        const canonical = isRecord(result.canonical_result)
          ? result.canonical_result
          : {};
        const local =
          typeof event.id === "string"
            ? await db.event_eventos.get(event.id)
            : undefined;
        if (
          local?.fazenda_id === gesture.fazenda_id &&
          event.id === canonical.evento_id &&
          typeof canonical.confirmed === "boolean" &&
          ["APPLIED", "CONFLICT"].includes(result.status)
        ) {
          const confirmation = canonical.outcome === "late" ? ("late" as const) : canonical.confirmed
            ? ("confirmed" as const)
            : ("collision" as const);
          await db.event_eventos.update(local.id, {
            sanitario_v3_confirmation: confirmation,
          });
          await db.event_eventos_sanitario.update(local.id, {
            sanitario_v3_confirmation: confirmation,
          });
        }
      }
      if (sanitarioV2CutoverRequired || missingAgendaDependency) {
        await upsertReconciliationObligations([
          { fazendaId: gesture.fazenda_id, scope: "sanitario-v2",
            origins: [{ client_tx_id: gesture.client_tx_id,
              client_op_ids: matchedForReconcile.map(({ op }) => op.client_op_id) }] },
        ]);
      }
      if (deathReconcileOps.length) {
        await upsertReconciliationObligations([{ fazendaId: gesture.fazenda_id, scope: "factual",
          tables: [...new Set(deathReconcileOps.map((op) => op.death_cancel ? "agenda_itens" : "animais"))],
          origins: [{ client_tx_id: gesture.client_tx_id, client_op_ids: deathReconcileOps.map(op => op.client_op_id) }] }]);
      }
      if (rejectedDeathCancellations.length) {
        for (const op of rejectedDeathCancellations) await rollbackOpLocal(op);
      }
      if (rejectedInventoryProjections.length) {
        // Read movements first: a concurrent commit can only reserve too much,
        // never count a new movement against an older, pre-debit lot snapshot.
        await upsertReconciliationObligations([{ fazendaId: gesture.fazenda_id, scope: "factual", tables: ["insumo_movimentacoes", "insumo_lotes"],
          origins: [{ client_tx_id: gesture.client_tx_id, client_op_ids: rejectedInventoryProjections.map(op => op.client_op_id) }] }]);
        for (const op of rejectedInventoryProjections) await rollbackOpLocal(op);
      }

      for (const { op, reason } of conflictingAgendaCreates) {
        const payload = isRecord(op.record.payload) ? op.record.payload : {};
        const draft = isRecord(payload.agenda) ? payload.agenda : {};
        const agendaId = typeof draft.id === "string" ? draft.id : null;
        if (!agendaId) continue;
        const agenda = await db.ops_sanitario_agenda_v2.get(agendaId);
        if (!agenda || agenda.fazenda_id !== gesture.fazenda_id || !op.domain_op_id || agenda.domain_op_id !== op.domain_op_id) continue;
        const queue = await db.queue_ops.toArray();
        const linked = queue.filter(other => other.client_op_id !== op.client_op_id && referencesLocalAgenda(other.record, agendaId));
        const linkedGestures = await db.queue_gestures.bulkGet(linked.map(other => other.client_tx_id));
        // A missing gesture is ambiguous: keep the projection rather than erase data.
        const dependencies = linked.some((other, index) => other.record?.fazenda_id === gesture.fazenda_id || !linkedGestures[index] || linkedGestures[index]?.fazenda_id === gesture.fazenda_id);
        const facts = (await db.event_eventos.toArray()).some(event => event.fazenda_id === gesture.fazenda_id && (event.source_sanitario_agenda_v2_id === agendaId || event.source_task_id === agendaId));
        const participants = await db.ops_sanitario_agenda_animais_v2.where("agenda_id").equals(agendaId).filter(row => row.fazenda_id === gesture.fazenda_id).toArray();
        const expectedAnimals = payload.animal_ids;
        const target = isRecord(agenda.metadata?.target) ? agenda.metadata.target : {};
        const expectedMetadata = { source: "sanitary_precheck_preview_v2", targetScope: target.scope, createsEvent: false };
        const altered = agenda.status !== "programada" || agenda.created_at !== agenda.updated_at || agenda.execution_evento_id != null || agenda.closing_barrier != null || Object.entries(draft).some(([key, value]) => JSON.stringify((agenda as unknown as Record<string, unknown>)[key]) !== JSON.stringify(value)) || !Array.isArray(expectedAnimals) || JSON.stringify(participants.map(row => row.animal_id).sort()) !== JSON.stringify([...expectedAnimals].sort()) || participants.some(row => row.planned_status !== "planejado" || row.execution_evento_id != null || row.not_executed_reason != null || row.created_at !== row.updated_at || JSON.stringify(row.metadata) !== JSON.stringify(expectedMetadata));
        if (dependencies || facts || altered) {
          await db.ops_sanitario_agenda_v2.update(agendaId, { status: agenda.status === "programada" ? "conflito_local" : agenda.status, metadata: { ...agenda.metadata, sync_open_identity_conflict: true, sync_agenda_rejection_reason: reason } });
          deleteIds.delete(op.client_op_id);
          operationUpdates.set(op.client_op_id, { sync_state: "REJECTED", next_attempt_at: undefined, blocked_reason: reason });
        } else {
          await db.ops_sanitario_agenda_animais_v2.where("agenda_id").equals(agendaId).filter(row => row.fazenda_id === gesture.fazenda_id).delete();
          await db.ops_sanitario_agenda_v2.delete(agendaId);
        }
      }

      if (deleteIds.size > 0) {
        await db.queue_ops.bulkDelete(Array.from(deleteIds));
      }
      for (const [clientOpId, update] of operationUpdates) {
        await db.queue_ops.update(clientOpId, update);
      }
      if (rejections.length > 0) {
        await db.queue_rejections.bulkAdd(rejections);
      }

      const remaining = await db.queue_ops
        .where("client_tx_id")
        .equals(gesture.client_tx_id)
        .toArray();
      const hasRetryable = remaining.some(
        (op) => op.sync_state === "RETRYABLE",
      );
      const hasBlocked = remaining.some(
        (op) => op.sync_state === "BLOCKED_DEPENDENCY",
      );
      const hasRejected =
        terminalRejection ||
        remaining.some((op) => op.sync_state === "REJECTED");
      const operationResults = mergeOperationAudit(
        current.operation_results ?? gesture.operation_results,
        audits,
      );

      if (
        remaining.length === 0 ||
        remaining.every((op) => op.sync_state === "REJECTED")
      ) {
        await db.queue_gestures.update(gesture.client_tx_id, {
          status: hasRejected ? "REJECTED" : "DONE",
          sync_result: hasRejected ? "REJECTED" : "APPLIED",
          completed_at: recordedAt,
          last_error: hasRejected
            ? "sanitario_v2 completed with rejection or conflict"
            : undefined,
          operation_results: operationResults,
        });
      } else if (hasRetryable) {
        await db.queue_gestures.update(gesture.client_tx_id, {
          status: "PENDING",
          sync_result: undefined,
          completed_at: undefined,
          retry_count: (current.retry_count ?? gesture.retry_count ?? 0) + 1,
          last_error: "sanitario_v2 retry scheduled with backoff",
          operation_results: operationResults,
        });
      } else if (hasBlocked) {
        await db.queue_gestures.update(gesture.client_tx_id, {
          status: "ERROR",
          sync_result: "ERROR",
          completed_at: recordedAt,
          last_error: "sanitario_v2 blocked by unavailable dependency",
          operation_results: operationResults,
        });
      } else {
        await db.queue_gestures.update(gesture.client_tx_id, {
          status: "PENDING",
          sync_result: undefined,
          completed_at: undefined,
          operation_results: operationResults,
        });
      }
      ackCommitted = true;
    },
  );
  await recordAcknowledgementIfCommitted(
    ackCommitted,
    gesture.client_tx_id,
    gesture.fazenda_id,
  );

  if (ackCommitted && (rejectedInventoryProjections.length || deathReconcileOps.length)) await drainReconciliationObligations(gesture.fazenda_id);
  await reconcileSanitarioV2Results(gesture.fazenda_id, matchedForReconcile);
  return true;
}

async function requeueErroredGestureIfUnchanged(
  gesture: Gesture,
  changes: Partial<Gesture>,
  ownerUserId: string,
): Promise<boolean> {
  let sessionChanged = false;
  const recoveryCancelled = new Error("Recovery auth context changed");
  const authSubscription = supabase.auth.onAuthStateChange?.(
    (_event, session) => {
      if (session?.user.id !== ownerUserId) {
        sessionChanged = true;
      }
    },
  )?.data.subscription;

  try {
    // Session checks can await refresh; keep them outside the IndexedDB transaction.
    const ownership = await getCurrentLocalReadOwnership();
    if (
      sessionChanged ||
      ownership.status !== "OWNED" ||
      ownership.currentUserId !== ownerUserId
    ) {
      return false;
    }

    return await db.transaction(
      "rw",
      [db.queue_gestures, db.queue_ops, db.local_ownership],
      async () => {
        if (sessionChanged) return false;
        // Pin this recovery to its original user, even if ownership changes while
        // the transaction waits for another tab's queue/reset transaction.
        const persistedOwnership = await evaluateLocalOwnership(ownerUserId);
        if (sessionChanged || persistedOwnership.status !== "OWNED")
          return false;
        const current = await db.queue_gestures.get(gesture.client_tx_id);
        // Recovery can race with another worker while awaiting session or storage.
        // Never overwrite a newer claim, retry schedule or terminal result.
        if (
          sessionChanged ||
          current?.status !== "ERROR" ||
          current.last_error !== gesture.last_error ||
          current.retry_count !== gesture.retry_count ||
          current.next_attempt_at !== gesture.next_attempt_at ||
          current.completed_at !== gesture.completed_at ||
          current.sync_result !== gesture.sync_result ||
          current.fazenda_id !== gesture.fazenda_id ||
          current.client_id !== gesture.client_id ||
          current.created_at !== gesture.created_at
        ) {
          return false;
        }

        // Check persisted work in the same transaction as the state transition:
        // a concurrent ACK must not leave a requeued gesture without operations.
        const queuedOps = await db.queue_ops
          .where("client_tx_id")
          .equals(gesture.client_tx_id)
          .count();
        if (queuedOps === 0 || sessionChanged) return false;

        await db.queue_gestures.update(gesture.client_tx_id, changes);
        // Throwing from the transaction rolls back a write pending at sign-out.
        if (sessionChanged) throw recoveryCancelled;
        return true;
      },
    );
  } catch (error) {
    // Auth revocation cancels only this recovery. Storage failures still propagate.
    if (error === recoveryCancelled) return false;
    throw error;
  } finally {
    authSubscription?.unsubscribe();
  }
}

export async function recoverErroredGesturesOnce() {
  const ownership = await getCurrentLocalReadOwnership();
  if (ownership.status !== "OWNED" || !ownership.currentUserId) return;

  const errored = await db.queue_gestures
    .where("status")
    .equals("ERROR")
    .toArray();
  const transient = errored.filter((gesture) =>
    isRecoverableSyncError(gesture.last_error),
  );
  const authBlocked = errored.filter((gesture) =>
    isAuthSyncError(gesture.last_error),
  );

  // Auth-blocked gestures replay only when a usable session exists (directly
  // or via refresh); otherwise they stay ERROR awaiting valid authentication.
  let authRecoverable: typeof authBlocked = [];
  if (authBlocked.length > 0 && (await tryGetUsableSession())) {
    authRecoverable = authBlocked;
  }

  const recoverable = [...transient, ...authRecoverable];

  if (recoverable.length === 0) return;

  let requeued = 0;
  for (const gesture of transient) {
    const recovered = await requeueErroredGestureIfUnchanged(
      gesture,
      {
        status: "PENDING",
        sync_result: undefined,
        completed_at: undefined,
        retry_count: 0,
        next_attempt_at: undefined,
        last_error:
          "Recovered transient sync error; retrying after worker startup",
      },
      ownership.currentUserId,
    );
    if (recovered) requeued += 1;
  }

  for (const gesture of authRecoverable) {
    const recovered = await requeueErroredGestureIfUnchanged(
      gesture,
      {
        status: "PENDING",
        sync_result: undefined,
        completed_at: undefined,
        retry_count: 0,
        last_error: "Recovered auth session; retrying after worker startup",
      },
      ownership.currentUserId,
    );
    if (recovered) requeued += 1;
  }

  if (requeued > 0) {
    console.warn(
      `[sync-worker] Re-queued ${requeued} recoverable ERROR gesture(s)`,
    );
  }
}

async function recoverInterruptedGesture(
  gesture: Gesture,
  ownerUserId: string,
) {
  const persistedOwnership = await evaluateLocalOwnership(ownerUserId);
  if (persistedOwnership.status !== "OWNED") return false;

  const current = await db.queue_gestures.get(gesture.client_tx_id);
  if (
    current?.status !== "SYNCING" ||
    current.fazenda_id !== gesture.fazenda_id ||
    current.client_id !== gesture.client_id ||
    current.created_at !== gesture.created_at
  )
    return false;

  const operationCount = await db.queue_ops
    .where("client_tx_id")
    .equals(gesture.client_tx_id)
    .count();
  // Zero operations cannot prove a remote apply; terminal-only operations
  // remain queued for processGesture's existing terminal classification.
  const changes: Partial<Gesture> =
    operationCount === 0
      ? {
          status: "ERROR",
          sync_result: "ERROR",
          completed_at: new Date().toISOString(),
          last_error:
            "Gesture sem operações enfileiradas; reconciliação manual necessária",
        }
      : {
          status: "PENDING",
          sync_result: undefined,
          completed_at: undefined,
          last_error:
            "Recovered interrupted sync; retrying with persisted identity",
        };
  await db.queue_gestures.update(gesture.client_tx_id, changes);
  return true;
}

export async function recoverStaleSyncingGesturesOnce() {
  const ownership = await getCurrentLocalReadOwnership();
  if (ownership.status !== "OWNED" || !ownership.currentUserId) return 0;
  const ownerUserId = ownership.currentUserId;
  let sessionChanged = false;
  let activeTransaction: Transaction | undefined;
  let authAbortedTransaction = false;
  let recovered = 0;
  const subscription = supabase.auth.onAuthStateChange?.((_event, session) => {
    if (session?.user.id === ownerUserId) return;
    sessionChanged = true;
    if (activeTransaction?.active) {
      authAbortedTransaction = true;
      activeTransaction.abort();
    }
  })?.data.subscription;

  try {
    const syncing = await db.queue_gestures
      .where("status")
      .equals("SYNCING")
      .toArray();
    for (const gesture of syncing) {
      if (sessionChanged) break;
      // Keep the processor's lock until Dexie commits or rolls back. Session
      // checks can refresh asynchronously and must stay outside the transaction.
      const didRecover = await withGestureLock(
        gesture.client_tx_id,
        async (acquired) => {
          if (!acquired || sessionChanged) return false;
          const currentOwnership = await getCurrentLocalReadOwnership();
          if (
            sessionChanged ||
            currentOwnership.status !== "OWNED" ||
            currentOwnership.currentUserId !== ownerUserId
          )
            return false;
          let transactionCompleted: Promise<void> | undefined;
          try {
            return await db.transaction(
              "rw",
              [db.queue_gestures, db.queue_ops, db.local_ownership],
              (transaction) => {
                if (sessionChanged) return false;
                activeTransaction = transaction;
                transactionCompleted = new Promise<void>((resolve) => {
                  transaction.on("complete", resolve);
                  transaction.on("abort", resolve);
                });
                return recoverInterruptedGesture(gesture, ownerUserId);
              },
            );
          } finally {
            // Dexie's rejection may precede the native abort event. Keep the
            // gesture lock until IndexedDB has actually completed the rollback.
            await transactionCompleted;
            activeTransaction = undefined;
          }
        },
      );
      if (didRecover) recovered += 1;
    }
  } catch (error) {
    // Only an abort initiated by this recovery's auth observer is cancellation.
    if (
      !authAbortedTransaction ||
      !(error instanceof Error) ||
      (error.name !== "AbortError" && error.name !== "PrematureCommitError")
    )
      throw error;
  } finally {
    subscription?.unsubscribe();
  }
  if (recovered > 0) {
    console.warn(
      `[sync-worker] Re-queued ${recovered} interrupted SYNCING gesture(s)`,
    );
  }
  return recovered;
}

export type SanitarioV2RecoveryTrigger =
  | "app_startup"
  | "reconcile_completed"
  | "reconciliation_drain"
  | "contract_version_updated"
  | "remote_dependency_recovered";

function isMissingSanitaryAgendaDependency(op: Operation, fazendaId: string): boolean {
  return op.sync_state === "BLOCKED_DEPENDENCY" && op.blocked_reason === "SANITARIO_AGENDA_NOT_FOUND" &&
    op.table === "sanitario_v2" && op.record?.domain === "sanitario_v2" && op.record.contract_version === 3 &&
    op.record.command === "reschedule_agenda" && op.record.fazenda_id === fazendaId;
}

function missingAgendaRecoveryTarget(op: Operation): { id: string; revision: number } | null {
  const envelope = op.record;
  const id = envelope.payload?.agenda_id, revision = envelope.expected_revision;
  if (typeof id !== "string" || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0 ||
      envelope.client_op_id !== op.client_op_id || envelope.client_tx_id !== op.client_tx_id ||
      envelope.domain_op_id !== op.domain_op_id) return null;
  return { id, revision };
}

function hasRecoverableMissingAgendaEvidence(op: Operation, gesture: Gesture | undefined, operations: Operation[], fazendaId: string): boolean {
  if (gesture?.fazenda_id !== fazendaId || gesture.status !== "ERROR") return false;
  const result = gesture.operation_results?.find(row => row.op_id === op.client_op_id &&
    row.client_op_id === op.client_op_id && row.domain_op_id === op.domain_op_id && row.matched &&
    row.status === "BLOCKED_DEPENDENCY" && row.reason_code === "SANITARIO_AGENDA_NOT_FOUND");
  return Boolean(result) && !findTerminalSanitaryPlanningDependencyV2(op, operations, gesture.operation_results ?? []) &&
    !hasPendingSanitaryPlanningDependencyV2(op, operations);
}

async function rearmMissingAgendaIfUnchanged(op: Operation, gesture: Gesture, ownerUserId: string, sessionChanged: () => boolean) {
  await db.transaction("rw", [db.queue_ops, db.queue_gestures, db.local_ownership], async () => {
    const owner = await evaluateLocalOwnership(ownerUserId);
    const current = await db.queue_ops.get(op.client_op_id);
    const currentGesture = await db.queue_gestures.get(op.client_tx_id);
    const allOps = await db.queue_ops.toArray();
    if (sessionChanged() || owner.status !== "OWNED" || JSON.stringify(current) !== JSON.stringify(op) ||
        JSON.stringify(currentGesture) !== JSON.stringify(gesture) ||
        !hasRecoverableMissingAgendaEvidence(op, currentGesture, allOps, gesture.fazenda_id)) return;
    await db.queue_ops.update(op.client_op_id, { sync_state: "PENDING", blocked_reason: undefined, next_attempt_at: undefined });
    await db.queue_gestures.update(op.client_tx_id, { status: "PENDING", sync_result: undefined, completed_at: undefined,
      last_error: "sanitario_v2 missing Agenda verified; retrying original operation" });
    if (sessionChanged()) throw new Error("SANITARIO_RECOVERY_AUTH_CHANGED");
  });
}

async function isSanitaryAgendaReadyForCas(fazendaId: string, target: { id: string; revision: number }): Promise<boolean> {
  const remote = await supabase.from("sanitario_agenda_v2").select("id,fazenda_id,revision")
    .eq("fazenda_id", fazendaId).eq("id", target.id).maybeSingle();
  if (remote.error) throw remote.error;
  return Boolean(remote.data && remote.data.id === target.id && remote.data.fazenda_id === fazendaId &&
    typeof remote.data.revision === "number" && remote.data.revision >= target.revision);
}

async function recoverOneMissingAgenda(op: Operation, operations: Operation[], fazendaId: string, ownerUserId: string, sessionChanged: () => boolean) {
  const target = missingAgendaRecoveryTarget(op);
  const gesture = await db.queue_gestures.get(op.client_tx_id);
  if (!target || !gesture || !hasRecoverableMissingAgendaEvidence(op, gesture, operations, fazendaId)) return;
  if (!await isSanitaryAgendaReadyForCas(fazendaId, target) || sessionChanged()) return;
  const currentOwnership = await getCurrentLocalReadOwnership();
  if (sessionChanged() || currentOwnership.status !== "OWNED" || currentOwnership.currentUserId !== ownerUserId) return;
  await rearmMissingAgendaIfUnchanged(op, gesture, ownerUserId, sessionChanged);
}

/** Re-arm only when the visible Agenda can be decided by server CAS without rebasing. */
async function recoverSanitaryMissingAgendaDependencies(fazendaId: string): Promise<number> {
  const ownership = await getCurrentLocalReadOwnership();
  if (ownership.status !== "OWNED" || !ownership.currentUserId)
    throw new Error("SANITARIO_DEPENDENCY_RECOVERY_AUTH_UNAVAILABLE");
  const ownerUserId = ownership.currentUserId;
  let sessionChanged = false;
  const subscription = supabase.auth.onAuthStateChange?.((_event, session) => {
    if (session?.user.id !== ownerUserId) sessionChanged = true;
  })?.data.subscription;
  try {
    const operations = await db.queue_ops.toArray();
    const candidates = operations.filter(op => isMissingSanitaryAgendaDependency(op, fazendaId));
    for (const op of candidates) {
      await recoverOneMissingAgenda(op, operations, fazendaId, ownerUserId, () => sessionChanged);
    }
    // A waiting or newly re-armed operation still needs its durable obligation.
    return candidates.length;
  } finally {
    subscription?.unsubscribe();
  }
}

export async function recoverBlockedSanitarioV2Operations(
  trigger: SanitarioV2RecoveryTrigger,
  excludedOpIds: ReadonlySet<string> = new Set(),
) {
  const ownership = await getCurrentLocalReadOwnership();
  if (ownership.status !== "OWNED") return 0;

  const blocked = await db.queue_ops
    .filter(
      (op) =>
        op.sync_state === "BLOCKED_DEPENDENCY" &&
        !(op.record?.domain === "sanitario_v2" && op.record.contract_version === 3 && op.record.command === "reschedule_agenda") &&
        ![
          "SANITARIO_V3_EXECUTION_NOT_ENABLED",
          "SANITARIO_FOUNDATION_COMPANION_REQUIRES_RECONCILIATION",
          "SANITARIO_RECEIPT_ABSENT",
          "SANITARIO_CLIENT_CONTRACT_OUTDATED",
        ].includes(op.blocked_reason ?? "") &&
        !excludedOpIds.has(op.client_op_id),
    )
    .toArray();
  if (blocked.length === 0) return 0;

  const transactionIds = Array.from(
    new Set(blocked.map((op) => op.client_tx_id)),
  );
  const now = new Date().toISOString();
  await db.transaction("rw", [db.queue_ops, db.queue_gestures], async () => {
    for (const op of blocked) {
      await db.queue_ops
        .where("client_op_id")
        .equals(op.client_op_id)
        .modify((queued) => {
          queued.sync_state = "PENDING";
          delete queued.next_attempt_at;
          delete queued.blocked_reason;
        });
    }
    for (const clientTxId of transactionIds) {
      await db.queue_gestures
        .where("client_tx_id")
        .equals(clientTxId)
        .modify((gesture) => {
          gesture.status = "PENDING";
          delete gesture.sync_result;
          delete gesture.completed_at;
          gesture.last_error = `sanitario_v2 dependency recovery: ${trigger} at ${now}`;
        });
    }
  });
  return blocked.length;
}

function logTokenExpiry(session: Session) {
  if (!import.meta.env.DEV) return;

  if (!session.expires_at) {
    console.debug("[sync-worker] Token expiry unavailable");
    return;
  }

  const tokenExpiry = new Date(session.expires_at * 1000);
  const now = new Date();
  const timeLeft = Math.floor(
    (tokenExpiry.getTime() - now.getTime()) / 1000 / 60,
  );
  console.debug("[sync-worker] Token expira em:", timeLeft, "minutos");
}

async function getValidSession() {
  const {
    data: { session },
    error: sessionError,
  } = await supabase.auth.getSession();

  if (!sessionError && session) {
    return { supabase, session };
  }

  const {
    data: { session: refreshedSession },
    error: refreshError,
  } = await supabase.auth.refreshSession();

  if (refreshError || !refreshedSession) {
    const reason =
      refreshError?.message ??
      sessionError?.message ??
      "session null after refresh";
    throw new Error(`Nao autenticado - sessao expirada (${reason})`);
  }

  return { supabase, session: refreshedSession };
}

async function tryGetUsableSession(): Promise<boolean> {
  try {
    await getValidSession();
    return true;
  } catch {
    return false;
  }
}

async function sendBatchRequest(
  accessToken: string,
  gesture: Gesture,
  ops: Record<string, unknown>[],
) {
  const controller = new AbortController();
  activeRequestController = controller;
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    return await fetch(`${env.supabaseFunctionsUrl}/sync-batch`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: env.supabasePublishableKey,
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        client_id: gesture.client_id,
        fazenda_id: gesture.fazenda_id,
        client_tx_id: gesture.client_tx_id,
        ops,
      }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
    if (activeRequestController === controller) {
      activeRequestController = null;
    }
  }
}

function shouldTransportStateExpectedRevision(
  op: Operation,
  remoteTable: string,
) {
  return (
    remoteTable === "animais" &&
    (op.action === "UPDATE" || op.action === "DELETE") &&
    op.expected_revision !== undefined
  );
}

function mapMovementForSync(op: Operation, fazendaId: string) {
  if (
    op.record.client_op_id !== op.client_op_id ||
    op.record.client_tx_id !== op.client_tx_id ||
    op.record.fazenda_id !== fazendaId
  ) {
    throw new Error("MOVEMENT_QUEUED_IDENTITY_MISMATCH");
  }
  return { ...op.record };
}

function queuedSanitaryEnvelope(op: Operation): Record<string, unknown> | null {
  if (!isRecord(op.record) || op.record.domain !== "sanitario_v2") return null;
  if (
    op.record.client_op_id !== op.client_op_id ||
    op.record.client_tx_id !== op.client_tx_id ||
    op.record.domain_op_id !== op.domain_op_id
  ) {
    throw new Error("SANITARIO_V2_QUEUED_IDENTITY_MISMATCH");
  }
  return { ...op.record };
}

function mapDeathCancellationForSync(op: Operation, fazendaId: string): Record<string, unknown> {
  if (op.table !== "agenda_itens" || op.action !== "UPDATE" ||
    op.record?.fazenda_id !== fazendaId || typeof op.record?.id !== "string" ||
    op.record?.status !== "cancelado") throw new Error("OBITO_AGENDA_INVALID_COMMAND");
  return {
    domain: "obito_agenda_v1", client_op_id: op.client_op_id,
    agenda_id: op.record.id, animal_id: op.death_cancel!.animal_id,
    death_event_id: op.death_cancel!.event_id, fazenda_id: fazendaId,
  };
}

function isProtocolAdoptionOperation(op: Operation) {
  return ["sanitary_protocol_adoption_v1", "sanitary_strategic_calendar_v1"].includes(String(op.record.domain));
}

export function mapOperationForSync(
  op: Operation,
  fazendaId: string,
): Record<string, unknown> {
  if (isCalfJourneyCommandOperation(op)) {
    const initial = op.record.command === "apply_calf_initial_weight";
    if (op.record.fazenda_id !== fazendaId || op.record.client_op_id !== op.client_op_id || op.record.client_tx_id !== op.client_tx_id ||
        op.record.event?.fazenda_id !== fazendaId || op.record.detail?.fazenda_id !== fazendaId ||
        op.record.event?.client_tx_id !== op.client_tx_id || op.record.detail?.client_tx_id !== op.client_tx_id ||
        op.record.event?.client_op_id !== op.client_op_id || op.record.event?.id !== op.record.detail?.evento_id ||
        (initial ? op.record.agenda_id !== undefined || op.record.event?.source_task_id != null : op.record.event?.source_task_id !== op.record.agenda_id))
      throw new Error("CALF_JOURNEY_QUEUED_IDENTITY_MISMATCH");
    return { ...op.record };
  }
  if (isProtocolAdoptionOperation(op)) {
    if (op.table !== "fazenda_sanidade_config" || op.action !== "UPDATE" ||
      op.record.fazenda_id !== fazendaId || op.record.client_op_id !== op.client_op_id ||
      op.record.client_tx_id !== op.client_tx_id) throw new Error("PROTOCOL_ADOPTION_IDENTITY_MISMATCH");
    return {
      domain: op.record.domain, contract_version: 1, fazenda_id: fazendaId,
      client_op_id: op.client_op_id, client_tx_id: op.client_tx_id,
      expected_revision: op.record.expected_revision,
      ...(op.record.domain === "sanitary_strategic_calendar_v1" ? { variant: op.record.variant } : { families: op.record.families }),
    };
  }
  if (op.death_cancel) return mapDeathCancellationForSync(op, fazendaId);
  if (isReproductionCommandOperation(op)) {
    if (op.record.fazenda_id !== fazendaId || op.record.client_op_id !== op.client_op_id || op.record.client_tx_id !== op.client_tx_id ||
        op.record.event?.fazenda_id !== fazendaId || op.record.detail?.fazenda_id !== fazendaId ||
        op.record.event?.client_tx_id !== op.client_tx_id || op.record.detail?.client_tx_id !== op.client_tx_id ||
        op.record.event?.client_op_id !== op.client_op_id || op.record.event?.id !== op.record.detail?.evento_id) {
      throw new Error("REPRODUCTION_QUEUED_IDENTITY_MISMATCH");
    }
    return { ...op.record };
  }
  if (isLotPastureOperation(op)) {
    if (op.record.fazenda_id !== fazendaId || op.record.client_op_id !== op.client_op_id || op.record.client_tx_id !== op.client_tx_id) {
      throw new Error("LOT_PASTURE_QUEUED_IDENTITY_MISMATCH");
    }
    return { ...op.record };
  }
  if (isMovementOperation(op)) return mapMovementForSync(op, fazendaId);
  const sanitary = queuedSanitaryEnvelope(op);
  if (sanitary)
    return sanitary.contract_version === 3
      ? { ...sanitary }
      : { ...sanitary, receipt_only: true };
  if (isCommercialPurchaseEnvelope(op.record)) {
    if (
      op.record.client_op_id !== op.client_op_id ||
      op.record.client_tx_id !== op.client_tx_id
    )
      throw new Error("COMMERCIAL_PURCHASE_QUEUED_IDENTITY_MISMATCH");
    return { ...op.record };
  }
  if (isCommercialOperationEnvelope(op.record)) {
    if (
      op.record.client_op_id !== op.client_op_id ||
      op.record.client_tx_id !== op.client_tx_id
    ) {
      throw new Error("COMMERCIAL_OPERATION_QUEUED_IDENTITY_MISMATCH");
    }
    return { ...op.record };
  }
  const remoteTable = getRemoteTableName(op.table);
  return {
    client_op_id: op.client_op_id,
    table: remoteTable,
    action: op.action,
    ...(shouldTransportStateExpectedRevision(op, remoteTable)
      ? { expected_revision: op.expected_revision }
      : {}),
    record: normalizeTableMutationRecord(remoteTable, op.record, fazendaId),
  };
}

function genericFactualRefresh(operations: Operation[], rejected: Operation[]) {
  const tables = new Set(operations.map(op => getRemoteTableName(op.table)));
  const inventory = rejected.some(op => op.table === "state_insumo_movimentacoes" && op.record.tipo === "consumo_sanitario");
  if (inventory) tables.add("insumo_lotes");
  return { tables, inventory };
}

async function reconcileRejectedGenericTables(farmId: string, tables: string[], inventory: boolean) {
  if (inventory) await drainReconciliationObligations(farmId);
  else await pullDataForFarm(farmId, tables, { mode: getReconciliationPullMode(farmId) });
}

async function reconcileGenericOperationResults(
  gesture: Gesture,
  operations: Operation[],
  results: SyncOperationResult[],
  isTerminalBlockedDependency?: TerminalBlockedDependencyClassifier,
) {
  const recordedAt = new Date().toISOString();
  const plan = planOperationReconciliation(
    operations,
    results,
    recordedAt,
    isTerminalBlockedDependency,
  );
  const adoptionOnly = operations.length > 0 && operations.every(isProtocolAdoptionOperation);
  if (plan.rejected.length === 0 && !adoptionOnly) return false;

  const rejectedOps = plan.rejected.map(({ op }) => op);
  const appliedOps = plan.applied.map(({ op }) => op);
  const retryableOps = [
    ...plan.retryable.map(({ op }) => op),
    ...plan.missing,
  ];
  const { tables: factualRefreshTables, inventory: rejectedSanitaryStock } = genericFactualRefresh([...appliedOps, ...rejectedOps], rejectedOps);
  if (
    plan.rejected.some(
      ({ result }) => result.reason_code === AGENDA_ALREADY_COMPLETED_REASON,
    )
  ) {
    factualRefreshTables.add("agenda_itens");
    factualRefreshTables.add("eventos");
    factualRefreshTables.add("eventos_sanitario");
  }
  const agendaV2Required = plan.rejected.some(
    ({ op }) => getRemoteTableName(op.table) === "sanitario_agenda_closures_v2",
  );
  const reconciliationRequirements = deriveReconciliationRequirements({
    fazendaId: gesture.fazenda_id,
    factualTables: Array.from(factualRefreshTables),
    agendaV2: agendaV2Required,
  });
  const transactionStores = Array.from(
    new Set([
      db.queue_gestures,
      db.queue_ops,
      db.queue_rejections,
      db.sync_reconcile_obligations,
      ...getAffectedStores([...rejectedOps, ...appliedOps]),
    ]),
  );

  let ackCommitted = false;
  // fallow-ignore-next-line complexity
  await db.transaction("rw", transactionStores, async () => {
    const current = await loadSyncingGestureAndPersistRequirements(
      gesture.client_tx_id,
      reconciliationRequirements,
      [...appliedOps, ...rejectedOps].map((op) => op.client_op_id),
    );
    if (!current) {
      return;
    }

    for (const op of [...rejectedOps].reverse()) {
      await rollbackOpLocal(op);
    }
    for (const op of sortOpsForSync(appliedOps)) {
      await reapplyOpLocal(op);
    }
    await preservePendingAnimalDeletesAfterRollback(
      gesture.fazenda_id,
      rejectedOps,
    );

    if (appliedOps.length > 0) {
      await db.queue_ops.bulkDelete(
        appliedOps.map((operation) => operation.client_op_id),
      );
    }

    for (const { op, result } of plan.rejected) {
      await db.queue_ops.update(op.client_op_id, {
        sync_state: "REJECTED",
        next_attempt_at: undefined,
        blocked_reason: result.reason_code ?? "SYNC_OPERATION_REJECTED",
      });
      await db.queue_rejections.add({
        client_tx_id: gesture.client_tx_id,
        client_op_id: op.client_op_id,
        fazenda_id: gesture.fazenda_id,
        table: op.table,
        action: op.action,
        reason_code: result.reason_code ?? "SYNC_OPERATION_REJECTED",
        reason_message:
          result.reason_message ?? `Operation result: ${result.status}`,
        created_at: recordedAt,
      });
    }

    for (const { op, result } of plan.retryable) {
      await db.queue_ops.update(
        op.client_op_id,
        getSanitarioRetryUpdate(
          op,
          Date.parse(recordedAt),
          result.reason_code ?? "SYNC_OPERATION_RETRYABLE",
        ),
      );
    }
    for (const op of plan.missing) {
      await db.queue_ops.update(
        op.client_op_id,
        getSanitarioRetryUpdate(
          op,
          Date.parse(recordedAt),
          "SYNC_RESULT_MISSING",
        ),
      );
    }

    const rejectionSummary = plan.rejected
      .map(
        ({ result }) =>
          `${result.reason_code ?? "UNKNOWN"}: ${result.reason_message ?? "-"}`,
      )
      .join(" | ");
    await db.queue_gestures.update(gesture.client_tx_id, {
      status: retryableOps.length > 0 ? "PENDING" : plan.rejected.length > 0 ? "REJECTED" : "DONE",
      sync_result: retryableOps.length > 0 ? undefined : plan.rejected.length > 0 ? "REJECTED" : "APPLIED",
      completed_at: retryableOps.length > 0 ? undefined : recordedAt,
      last_error: rejectionSummary || (plan.rejected.length > 0 ? "Gesture has rejected operations" : plan.retryable[0]?.result.reason_code),
      operation_results: mergeOperationAudit(
        current.operation_results ?? gesture.operation_results,
        plan.audits,
      ),
    });
    ackCommitted = true;
  });
  await recordAcknowledgementIfCommitted(
    ackCommitted,
    gesture.client_tx_id,
    gesture.fazenda_id,
  );

  const remoteTables = Array.from(
    new Set(
      [...appliedOps, ...rejectedOps].map((operation) =>
        getRemoteTableName(operation.table),
      ),
    ),
  );
  if (remoteTables.length > 0) {
    try {
      await reconcileRejectedGenericTables(gesture.fazenda_id, remoteTables, rejectedSanitaryStock);
    } catch (error) {
      console.warn(
        `[sync-worker] mixed-result pull failed for TX ${gesture.client_tx_id}:`,
        error,
      );
    }
  }

  if (
    plan.rejected.some(
      ({ result }) => result.reason_code === AGENDA_ALREADY_COMPLETED_REASON,
    )
  ) {
    try {
      await pullDataForFarm(
        gesture.fazenda_id,
        ["agenda_itens", "eventos", "eventos_sanitario"],
        { mode: getReconciliationPullMode(gesture.fazenda_id) },
      );
    } catch (error) {
      console.warn(
        `[sync-worker] agenda reconciliation pull failed for TX ${gesture.client_tx_id}:`,
        error,
      );
    }
  }

  if (
    plan.rejected.some(
      ({ op }) =>
        getRemoteTableName(op.table) === "sanitario_agenda_closures_v2",
    )
  ) {
    try {
      await pullSanitarioAgendaV2(gesture.fazenda_id);
    } catch (error) {
      console.warn(
        `[sync-worker] agenda v2 operation reconciliation pull failed for TX ${gesture.client_tx_id}:`,
        error,
      );
    }
  }

  return true;
}

function buildTerminalBlockedDependencyClassifier(
  operations: Operation[],
  results: SyncOperationResult[],
): TerminalBlockedDependencyClassifier {
  const resultsByOpId = new Map(
    results
      .filter(
        (result) =>
          !result.client_op_id || result.client_op_id === result.op_id,
      )
      .map((result) => [result.op_id, result]),
  );
  const eventOperationsById = new Map(
    operations
      .filter((operation) => getRemoteTableName(operation.table) === "eventos")
      .map((operation) => [String(operation.record?.id ?? ""), operation]),
  );

  return ({ op, result }: OperationResultMatch) => {
    if (
      result.status !== "BLOCKED_DEPENDENCY" ||
      result.retryable === true ||
      getRemoteTableName(op.table) !== "eventos_reproducao"
    ) {
      return false;
    }

    const dependency = eventOperationsById.get(
      String(op.record?.evento_id ?? ""),
    );
    if (!dependency) return false;

    const dependencyResult = resultsByOpId.get(dependency.client_op_id);
    return (
      dependencyResult?.status === "REJECTED" ||
      dependencyResult?.status === "CONFLICT"
    );
  };
}

// fallow-ignore-next-line complexity
export async function processGesture(gesture: Gesture) {
  const ownership = await getCurrentLocalReadOwnership();
  if (ownership.status !== "OWNED") return;

  // fallow-ignore-next-line complexity
  return withGestureLock(gesture.client_tx_id, async (acquired) => {
    if (!acquired) {
      // Loser worker: another processor is actively holding the lock for this gesture
      return;
    }

    // PATCH 1: Atomic claim inside exclusive Dexie transaction
    const claimAcquired = await db.transaction(
      "rw",
      [db.queue_gestures],
      async () => {
        const current = await db.queue_gestures.get(gesture.client_tx_id);
        if (
          !current ||
          current.status !== "PENDING" ||
          !isGestureReadyForSync(current)
        ) {
          return false;
        }
        await db.queue_gestures.update(gesture.client_tx_id, {
          status: "SYNCING",
          sync_result: undefined,
          completed_at: undefined,
          next_attempt_at: undefined,
        });
        return true;
      },
    );

    if (!claimAcquired) {
      // Gesture is not PENDING (already claimed, terminal, or completed)
      return;
    }
    await recordGestureDiagnostic(gesture.client_tx_id, gesture.fazenda_id, {
      last_attempt_started_at: new Date().toISOString(),
      result_received_at: undefined,
      ack_installed_at: undefined,
      blocked: undefined,
    });

    // PATCH 2: Revalidate work AFTER successful claim
    const queuedOps = await db.queue_ops
      .where("client_tx_id")
      .equals(gesture.client_tx_id)
      .toArray();
    const legacyWithdrawal = queuedOps.some((op) => {
      if (op.table !== "sociedade_animais" || op.action !== "UPDATE" || op.record?.status !== "encerrado" ||
          !["retirada_sociedade", "encerramento_sociedade"].includes(String(op.record.motivo_saida))) return false;
      return !isRecord(op.record.payload) || typeof op.record.payload.physicalRemoval !== "boolean";
    });
    if (legacyWithdrawal) {
      try {
        const { session } = await getValidSession();
        await revalidateRecoveredFarmForSync(session, gesture.fazenda_id);
        if (await recoverLegacyPhysicalWithdrawal(gesture)) return;
      } catch {
        // Keep the original operations when the remote state cannot be verified.
      }
      await db.transaction("rw", [db.queue_ops, db.queue_gestures], async () => {
        for (const op of queuedOps) if (op.sync_state !== "REJECTED" && op.sync_state !== "RECONCILE")
          await db.queue_ops.update(op.client_op_id, { sync_state: "BLOCKED_DEPENDENCY", blocked_reason: "WITHDRAWAL_LEGACY_REVIEW_REQUIRED" });
        await db.queue_gestures.update(gesture.client_tx_id, { status: "PENDING", last_error: "WITHDRAWAL_LEGACY_REVIEW_REQUIRED" });
      });
      return;
    }
    if (queuedOps.some((op) => op.sanitary_receipt)) {
      // Restart after receipt installation does not need another remote write.
      // Other domains and terminal siblings retain their exact queued state.
      const recovered = queuedOps.filter(
        (op) =>
          op.sanitary_receipt ||
          (op.record.tipo === "consumo_sanitario" &&
            op.sync_state !== "REJECTED"),
      );
      await processSanitarioCanonicalResults(
        gesture,
        recovered,
        recovered.map(
          (op) =>
            op.sanitary_receipt ?? {
              op_id: op.client_op_id,
              client_op_id: op.client_op_id,
              domain_op_id: op.domain_op_id,
              status: "BLOCKED_DEPENDENCY",
              retryable: false,
              reason_code:
                "SANITARIO_FOUNDATION_COMPANION_REQUIRES_RECONCILIATION",
            },
        ),
      );
      return;
    }
    const legacyReproduction = queuedOps.filter(op => op.sync_state !== "REJECTED" && (op.table === "eventos_reproducao" || (op.table === "eventos" && op.record?.dominio === "reproducao")));
    if (legacyReproduction.length) {
      try {
        const { session } = await getValidSession();
        await revalidateRecoveredFarmForSync(session, gesture.fazenda_id);
        if (await recoverLegacyReproductionGesture(gesture)) return;
      } catch {
        // Preserve the original queue whenever auth or the remote observation is unavailable.
      }
      await db.transaction("rw", [db.queue_ops, db.queue_gestures], async () => {
        for (const op of legacyReproduction) await db.queue_ops.update(op.client_op_id, { sync_state: "BLOCKED_DEPENDENCY", blocked_reason: "REPRODUCTION_LEGACY_RECONCILIATION_REQUIRED" });
        await db.queue_gestures.update(gesture.client_tx_id, { status: "PENDING", last_error: "REPRODUCTION_LEGACY_RECONCILIATION_REQUIRED" });
      });
      return;
    }
    // Older clients queued the individual writes of a calf gesture separately.
    // Their remote outcome may already be partial; never replay or roll them back
    // as if they were a new atomic command.
    const calfMilestones = new Set(["pesagem_d7", "pesagem_d30", "desmame"]);
    const isCalfEvent = (record: unknown) => {
      if (!isRecord(record) || !isRecord(record.payload)) return false;
      return (record.payload.fase === "neonatal" && record.dominio === "pesagem") ||
        (record.payload.journey === "cria" && typeof record.payload.milestone_key === "string" && calfMilestones.has(record.payload.milestone_key));
    };
    let hasLegacyCalf = false;
    for (const op of queuedOps) {
      if (isCalfJourneyCommandOperation(op) || op.sync_state === "REJECTED") continue;
      if (op.table === "eventos" && isCalfEvent(op.record)) hasLegacyCalf = true;
      if ((op.table === "eventos_pesagem" || op.table === "eventos_nutricao") && op.record?.evento_id) {
        const event = await db.event_eventos.get(op.record.evento_id);
        if (isCalfEvent(event)) hasLegacyCalf = true;
      }
      if (op.table === "agenda_itens" && op.record?.status === "concluido") {
        const item = await db.state_agenda_itens.get(op.record.id);
        const milestone = item?.payload?.milestone_key ?? item?.source_ref?.milestone_key ?? item?.tipo;
        if (typeof milestone === "string" && calfMilestones.has(milestone)) hasLegacyCalf = true;
      }
      if (op.table === "animais" && op.action === "UPDATE") {
        const current = op.record?.payload;
        const previous = op.before_snapshot?.payload;
        for (const field of ["initial_weight_kg", "initial_weight_event_id", "initial_weight_recorded_at"]) {
          if (current?.neonatal_setup?.[field] !== undefined &&
              current.neonatal_setup[field] !== previous?.neonatal_setup?.[field]) hasLegacyCalf = true;
        }
        if (current?.weaning?.event_id && current.weaning.event_id !== previous?.weaning?.event_id) hasLegacyCalf = true;
      }
    }
    if (hasLegacyCalf) {
      await db.transaction("rw", [db.queue_ops, db.queue_gestures], async () => {
        for (const op of queuedOps) if (op.sync_state !== "REJECTED" && op.sync_state !== "RECONCILE")
          await db.queue_ops.update(op.client_op_id, { sync_state: "BLOCKED_DEPENDENCY", blocked_reason: "CALF_JOURNEY_LEGACY_REVIEW_REQUIRED" });
        await db.queue_gestures.update(gesture.client_tx_id, { status: "PENDING", last_error: "CALF_JOURNEY_LEGACY_REVIEW_REQUIRED" });
      });
      return;
    }
    if (queuedOps.some(op => isCalfJourneyCommandOperation(op) && op.sync_state === "RECONCILE")) {
      await drainReconciliationObligations(gesture.fazenda_id);
      const remaining = await db.queue_ops.where("client_tx_id").equals(gesture.client_tx_id).toArray();
      const current = await db.queue_gestures.get(gesture.client_tx_id);
      if (current?.status === "SYNCING") await db.queue_gestures.update(gesture.client_tx_id, {
        status: "PENDING", last_error: remaining.some(op => isCalfJourneyCommandOperation(op) && op.sync_state === "RECONCILE")
          ? "CALF_JOURNEY_RECONCILIATION_PENDING" : undefined,
      });
      return;
    }
    const readyOps = selectReproductionReadyOps(queuedOps, queuedOps.filter(
      (op) => op.sync_state !== "REJECTED" && isOperationReadyForSync(op),
    ));
    const deathEvent = queuedOps.find((op) =>
      op.table === "eventos" && op.action === "INSERT" && op.record?.dominio === "obito");
    const deathState = queuedOps.find((op) =>
      op.table === "animais" && op.action === "UPDATE" && op.record?.status === "morto" &&
      op.record.id === deathEvent?.record.animal_id);
    const withdrawal = queuedOps.some((op) =>
      (op.table === "animais" && op.action === "UPDATE" && op.record?.status === "retirado") ||
      (op.table === "sociedades_pecuarias" && op.action === "UPDATE" && op.record?.status === "encerrada"));
    if (((deathEvent && deathState) || withdrawal) && readyOps.length !== queuedOps.length) {
      const rejected = queuedOps.some((op) => op.sync_state === "REJECTED");
      const retryDates = queuedOps.map((op) => op.next_attempt_at)
        .filter((value): value is string => typeof value === "string" && Date.parse(value) > Date.now())
        .sort();
      await db.queue_gestures.update(gesture.client_tx_id, {
        status: rejected ? "REJECTED" : "PENDING",
        next_attempt_at: retryDates.at(-1),
        last_error: withdrawal ? "RETIRADA_ATOMIC_OPERATIONS_NOT_READY" : "OBITO_ATOMIC_OPERATIONS_NOT_READY",
      });
      return;
    }
    await recordGestureDiagnostic(gesture.client_tx_id, gesture.fazenda_id, {
      client_op_ids: readyOps.map((op) => op.client_op_id),
    });

    if (readyOps.length === 0) {
      const hasDeferredRetry = queuedOps.some(
        (op) => op.sync_state === "RETRYABLE",
      );
      const hasBlockedDependency = queuedOps.some(
        (op) => op.sync_state === "BLOCKED_DEPENDENCY",
      );
      if (queuedOps.some(op => op.sync_state !== "REJECTED" &&
        (isMovementOperation(op) || isLotPastureOperation(op) || isReproductionCommandOperation(op) || isCalfJourneyCommandOperation(op)))) {
        await db.queue_gestures.update(gesture.client_tx_id, {
          status: "PENDING",
          completed_at: undefined,
          last_error:
            "Movimentação aguarda retry ou resultado efetivo/reconciliação",
        });
        return;
      }
      const hasRejectedOperation = queuedOps.some(
        (op) => op.sync_state === "REJECTED",
      );

      // fallow-ignore-next-line complexity
      await db.transaction("rw", [db.queue_gestures], async () => {
        const current = await db.queue_gestures.get(gesture.client_tx_id);
        if (current?.status !== "SYNCING") return;

        // Legacy/corrupt gesture without queued operations: there is no
        // persisted proof of any remote apply, so never fabricate DONE.
        if (queuedOps.length === 0) {
          await db.queue_gestures.update(gesture.client_tx_id, {
            status: "ERROR",
            sync_result: "ERROR",
            completed_at: new Date().toISOString(),
            last_error:
              "Gesture sem operações enfileiradas; reconciliação manual necessária",
          });
          return;
        }

        await db.queue_gestures.update(gesture.client_tx_id, {
          status: hasDeferredRetry
            ? "PENDING"
            : hasRejectedOperation
              ? "REJECTED"
              : hasBlockedDependency
                ? "ERROR"
                : "DONE",
          sync_result:
            hasRejectedOperation && !hasDeferredRetry
              ? "REJECTED"
              : hasBlockedDependency && !hasDeferredRetry
                ? "ERROR"
                : undefined,
          completed_at:
            (hasRejectedOperation || hasBlockedDependency) && !hasDeferredRetry
              ? new Date().toISOString()
              : undefined,
          last_error: hasDeferredRetry
            ? "sanitario_v2 retry waiting for backoff"
            : hasRejectedOperation
              ? "Gesture possui operações rejeitadas aguardando reconciliação"
              : hasBlockedDependency
                ? "sanitario_v2 blocked by unavailable dependency"
                : undefined,
        });
      });
      return;
    }

    let ops = sortOpsForSync(readyOps);
    const calfCommands = ops.filter(isCalfJourneyCommandOperation);
    if (calfCommands.length) {
      const companions = queuedOps.filter(op => !isCalfJourneyCommandOperation(op));
      const ordinaryCompanions = companions.filter(op => !isMovementOperation(op));
      if (ordinaryCompanions.length) {
        const readyCompanions = ops.filter(op => !isCalfJourneyCommandOperation(op) && !isMovementOperation(op));
        if (!readyCompanions.length) {
          await db.queue_gestures.update(gesture.client_tx_id, { status: ordinaryCompanions.some(op => op.sync_state === "REJECTED") ? "REJECTED" : "PENDING",
            last_error: "CALF_JOURNEY_COMPANION_RECONCILIATION_PENDING" });
          return;
        }
        ops = readyCompanions;
      } else ops = [calfCommands[0]];
    }
    if (hasPendingBirthForOperations(ops, await db.queue_ops.toArray(), gesture.fazenda_id)) {
      await db.queue_gestures.update(gesture.client_tx_id, { status: "PENDING", last_error: "REPRODUCTION_BIRTH_PREDECESSOR_PENDING" });
      return;
    }
    for (const op of ops.filter(isReproductionCommandOperation)) {
      const predecessor = await assessReproductionPredecessors(op);
      if (predecessor !== "READY") {
        await db.queue_gestures.update(gesture.client_tx_id, { status: "PENDING", last_error: predecessor === "WAIT" ? "REPRODUCTION_PREDECESSOR_PENDING" : "REPRODUCTION_PREDECESSOR_REVIEW_REQUIRED" });
        return;
      }
    }
    if (
      ops.some(
        (op) =>
          op.record?.domain === "sanitario_v2",
      )
    ) {
      const pendingPlanning = await db.queue_ops.toArray();
      if (
        ops.some((op) =>
          hasPendingSanitaryPlanningDependencyV2(op, pendingPlanning),
        )
      ) {
        await db.queue_gestures.update(gesture.client_tx_id, {
          status: "PENDING",
          last_error: "SANITARIO_LOCAL_PREDECESSOR_PENDING",
        });
        return;
      }
    }

    try {
      const { supabase, session } = await getValidSession();
      await revalidateRecoveredFarmForSync(session, gesture.fazenda_id);
      const commercialOperation = buildCommercialOperationEnvelope(
        ops,
        gesture.fazenda_id,
      );
      const commercialPurchase = commercialOperation
        ? null
        : buildCommercialPurchaseEnvelope(ops, gesture.fazenda_id);
      const commercialCommand = commercialOperation ?? commercialPurchase;
      const mappedOps = commercialCommand
        ? [{ ...commercialCommand }]
        : ops.map((op) => mapOperationForSync(op, gesture.fazenda_id));

      if (import.meta.env.DEV) {
        console.debug(
          "[sync-worker] Tentando sync do TX:",
          gesture.client_tx_id.substring(0, 8),
        );
      }
      logTokenExpiry(session);

      let response = await sendBatchRequest(
        session.access_token,
        gesture,
        mappedOps,
      );

      if (response.status === 401) {
        await recordGestureDiagnostic(
          gesture.client_tx_id,
          gesture.fazenda_id,
          {
            last_failure: {
              code: "HTTP_401",
              cause_code: "HTTP_401",
              observed_at: new Date().toISOString(),
              retry_count: gesture.retry_count ?? 0,
            },
          },
        );
        console.warn(
          "[sync-worker] HTTP 401 on sync-batch, attempting refresh + single retry",
        );

        const {
          data: { session: refreshedSession },
          error: refreshError,
        } = await supabase.auth.refreshSession();

        if (refreshError || !refreshedSession) {
          throw new Error(
            `HTTP 401 - refresh failed: ${refreshError?.message ?? "no session"}`,
          );
        }

        logTokenExpiry(refreshedSession);
        await revalidateRecoveredFarmForSync(refreshedSession, gesture.fazenda_id);
        response = await sendBatchRequest(
          refreshedSession.access_token,
          gesture,
          mappedOps,
        );
      }

      if (!response.ok) {
        const retryAfterAt =
          response.status === 429
            ? parseRetryAfter(response.headers.get("Retry-After"))
            : undefined;
        let errorBody: string | null = null;
        try {
          errorBody = await response.text();
        } catch {
          errorBody = null;
        }

        console.error(
          "[sync-worker] HTTP Error:",
          response.status,
          response.statusText,
          errorBody ? `- ${errorBody}` : "",
        );
        throw new HttpSyncError(
          response.status,
          `HTTP ${response.status}${errorBody ? ` - ${errorBody}` : ""}`,
          retryAfterAt,
        );
      }

      const result = (await response.json()) as SyncBatchResponse;
      if (!Array.isArray(result.results)) {
        throw new Error("Invalid sync-batch response: results missing");
      }
      if (result.results.some(row => row.reason_code === "WITHDRAWAL_LEGACY_REVIEW_REQUIRED")) {
        await db.transaction("rw", [db.queue_ops, db.queue_gestures], async () => {
          const current = await db.queue_gestures.get(gesture.client_tx_id);
          if (current?.status !== "SYNCING") return;
          for (const op of ops) await db.queue_ops.update(op.client_op_id, {
            sync_state: "BLOCKED_DEPENDENCY", blocked_reason: "WITHDRAWAL_LEGACY_REVIEW_REQUIRED",
          });
          await db.queue_gestures.update(gesture.client_tx_id, { status: "PENDING", last_error: "WITHDRAWAL_LEGACY_REVIEW_REQUIRED" });
        });
        return;
      }
      if (
        result.results.every(
          (row) =>
            isRecord(row) &&
            typeof row.op_id === "string" &&
            [
              "APPLIED",
              "APPLIED_ALTERED",
              "RETRYABLE",
              "REJECTED",
              "CONFLICT",
              "BLOCKED_DEPENDENCY",
            ].includes(String(row.status)),
        )
      ) {
        await recordGestureDiagnostic(
          gesture.client_tx_id,
          gesture.fazenda_id,
          {
            result_received_at: new Date().toISOString(),
          },
        );
      }
      const calfJourneyOps = ops.filter(isCalfJourneyCommandOperation);
      if (calfJourneyOps.length) {
        if (ops.length !== calfJourneyOps.length) throw new Error("CALF_JOURNEY_MIXED_GESTURE_INVALID");
        await recordCalfJourneyResults(gesture, calfJourneyOps, result.results);
        await drainReconciliationObligations(gesture.fazenda_id);
        return;
      }
      const reproductionOps = ops.filter(isReproductionCommandOperation);
      if (reproductionOps.length) {
        await recordReproductionResults(gesture, reproductionOps, result.results);
        await drainReconciliationObligations(gesture.fazenda_id);
        return;
      }
      const movementOps = ops.filter(isMovementOperation);
      if (movementOps.length) {
        await recordMovementResults(
          gesture,
          movementOps,
          result.results,
          ops.length !== movementOps.length,
        );
        await drainReconciliationObligations(gesture.fazenda_id);
        ops = ops.filter((op) => !isMovementOperation(op));
        result.results = result.results.filter(
          (row) => !movementOps.some((op) => op.client_op_id === row.op_id),
        );
        if (!ops.length) return;
      }
      const lotPastureOps = ops.filter(isLotPastureOperation);
      if (lotPastureOps.length) {
        await recordLotPastureResults(gesture, lotPastureOps, result.results);
        await drainReconciliationObligations(gesture.fazenda_id);
        ops = ops.filter(op => !isLotPastureOperation(op));
        result.results = result.results.filter(row => !lotPastureOps.some(op => op.client_op_id === row.op_id));
        if (!ops.length) return;
      }
      const handledSanitarioV2 = await processSanitarioCanonicalResults(
        gesture,
        ops,
        result.results,
      );
      if (handledSanitarioV2) return;

      const genericRecordedAt = new Date().toISOString();
      const isTerminalBlockedDependency =
        buildTerminalBlockedDependencyClassifier(ops, result.results);
      const genericPlan = planOperationReconciliation(
        ops,
        result.results,
        genericRecordedAt,
        isTerminalBlockedDependency,
      );
      const hasCommercialPurchase = commercialCommand !== null;
      const allApplied = hasCommercialPurchase
        ? result.results.every(
            (r) => r.status === "APPLIED" || r.status === "APPLIED_ALTERED",
          )
        : genericPlan.applied.length === ops.length &&
          genericPlan.rejected.length === 0 &&
          genericPlan.retryable.length === 0 &&
          genericPlan.missing.length === 0;
      const hasReproductionOperation = ops.some(
        (op) =>
          getRemoteTableName(op.table) === "eventos_reproducao" &&
          SYNCED_REPRODUCTION_TYPES.has(String(op.record?.tipo)),
      );
      const isTerminalReproductionResult = (entry: SyncOperationResult) =>
        entry.status === "REJECTED" ||
        (hasReproductionOperation && entry.status === "CONFLICT") ||
        genericPlan.rejected.some(
          ({ result: rejectedResult }) =>
            rejectedResult.op_id === entry.op_id &&
            rejectedResult.status === "BLOCKED_DEPENDENCY",
        );
      const isTerminalResult = (entry: SyncOperationResult) =>
        isTerminalReproductionResult(entry) ||
        (hasCommercialPurchase &&
          (entry.status === "REJECTED" || entry.status === "CONFLICT"));
      const hasRejected = hasCommercialPurchase
        ? result.results.some(isTerminalResult)
        : genericPlan.rejected.length > 0;

      if (allApplied) {
        const completedAt = new Date().toISOString();
        const syncResult = result.results.some(
          (entry) => entry.status === "APPLIED_ALTERED",
        )
          ? "APPLIED_ALTERED"
          : "APPLIED";
        const remoteTablesTouched = new Set(
          ops.map((op) => getRemoteTableName(op.table)),
        );
        const refreshTables = new Set<string>();

        // Both INSERT and UPDATE need the authoritative server CAS revision.
        const hasAnimalInsert = ops.some(
          (op) => getRemoteTableName(op.table) === "animais" && op.action === "INSERT",
        );
        if (
          hasAnimalInsert || ops.some(
            (op) =>
              getRemoteTableName(op.table) === "animais" &&
              op.action === "UPDATE",
          )
        ) {
          refreshTables.add("animais");
        }

        if (hasCommercialPurchase) {
          refreshTables.add("animais");
          refreshTables.add("eventos");
          refreshTables.add("eventos_comercial");
        }

        if (remoteTablesTouched.has("sociedade_animais")) refreshTables.add("sociedade_animais");
        if (remoteTablesTouched.has("sociedades_pecuarias")) refreshTables.add("sociedades_pecuarias");

        // Agenda pode ser gerada automaticamente por trigger ao inserir/atualizar animais.
        if (remoteTablesTouched.has("animais")) {
          refreshTables.add("agenda_itens");
        }
        // Conclusao de pendencia sanitária altera evento e agenda no servidor.
        if (
          remoteTablesTouched.has("eventos") ||
          remoteTablesTouched.has("eventos_sanitario") ||
          remoteTablesTouched.has("agenda_itens")
        ) {
          refreshTables.add("agenda_itens");
          refreshTables.add("eventos");
          refreshTables.add("eventos_sanitario");
        }
        if (
          remoteTablesTouched.has("protocolos_sanitarios") ||
          remoteTablesTouched.has("protocolos_sanitarios_itens") ||
          remoteTablesTouched.has("fazenda_sanidade_config")
        ) {
          refreshTables.add("protocolos_sanitarios");
          refreshTables.add("protocolos_sanitarios_itens");
          refreshTables.add("agenda_itens");
          refreshTables.add("fazenda_sanidade_config");
        }
        if (remoteTablesTouched.has("insumo_movimentacoes") || remoteTablesTouched.has("insumo_lotes")) {
          refreshTables.add("insumo_lotes");
          refreshTables.add("insumo_movimentacoes");
        }
        for (const detailTable of STANDARD_EVENT_DETAIL_REMOTE_TABLES) {
          if (remoteTablesTouched.has(detailTable)) {
            refreshTables.add(detailTable);
          }
        }

        const hasReproductionDetail = ops.some(
          (op) =>
            getRemoteTableName(op.table) === "eventos_reproducao" &&
            op.action === "INSERT" &&
            SYNCED_REPRODUCTION_TYPES.has(String(op.record?.tipo)),
        );
        const agendaV2Touched = Array.from(remoteTablesTouched).some((table) =>
          SANITARIO_AGENDA_V2_REMOTE_TABLES.has(table),
        ) || (remoteTablesTouched.has("sociedade_animais") && ops.some((op) =>
          getRemoteTableName(op.table) === "animais" && op.action === "UPDATE" && op.record?.status === "retirado"));
        const reconciliationRequirements = deriveReconciliationRequirements({
          fazendaId: gesture.fazenda_id,
          factualTables: Array.from(refreshTables),
          reproduction: hasReproductionDetail,
          agendaV2: agendaV2Touched,
        });

        let ackCommitted = false;
        await db.transaction(
          "rw",
          [db.queue_gestures, db.queue_ops, db.sync_reconcile_obligations, db.local_animal_edit_drafts_v2],
          async () => {
            const current = await loadSyncingGestureAndPersistRequirements(
              gesture.client_tx_id,
              reconciliationRequirements,
              ops.map((op) => op.client_op_id),
            );
            if (!current) {
              return;
            }

            const acknowledgedDrafts = ops.some(op => op.table === "animais" && op.action === "UPDATE")
              ? await db.local_animal_edit_drafts_v2.where("fazenda_id").equals(gesture.fazenda_id).toArray()
              : [];
            for (const draft of acknowledgedDrafts) {
              let changed = false;
              const remainingVersions = [];
              for (const version of draftVersions(draft)) {
                const submitted = version.submission;
                const applied = submitted?.client_tx_id === gesture.client_tx_id && result.results.some(entry => entry.op_id === submitted.client_op_id && entry.status === "APPLIED");
                if (submitted && applied && submitted.version_id === version.version_id) {
                  changed = true;
                  continue;
                } else if (submitted && applied) {
                  const operation = ops.find(op => op.client_op_id === submitted.client_op_id);
                  if (operation?.table === "animais" && operation.action === "UPDATE" &&
                      operation.record.id === draft.animal_id && operation.record.fazenda_id === draft.fazenda_id &&
                      operation.before_snapshot && Number.isSafeInteger(operation.expected_revision) && Number(operation.expected_revision) > 0) {
                    // The server trigger advances one revision per accepted UPDATE; a pull must still match.
                    version.baseline = { ...operation.before_snapshot, ...operation.record, revision: Number(operation.expected_revision) + 1 } as Animal;
                    version.submission = undefined;
                    changed = true;
                  }
                }
                remainingVersions.push(version);
              }
              if (changed) {
                const packed = packDraftVersions(remainingVersions);
                if (packed) await db.local_animal_edit_drafts_v2.put(packed);
                else await db.local_animal_edit_drafts_v2.delete([draft.user_id, draft.fazenda_id, draft.animal_id]);
              }
            }

            await db.queue_ops.bulkDelete(
              ops.map((operation) => operation.client_op_id),
            );
            const remaining = await db.queue_ops
              .where("client_tx_id")
              .equals(gesture.client_tx_id)
              .toArray();
            const hasRemainingRejected = remaining.some(
              (operation) => operation.sync_state === "REJECTED",
            );
            const movementRejected = hasRejectedMovement(current);
            await db.queue_gestures.update(gesture.client_tx_id, {
              status:
                remaining.length === 0
                  ? movementRejected
                    ? "REJECTED"
                    : "DONE"
                  : hasRemainingRejected
                    ? "REJECTED"
                    : "PENDING",
              sync_result:
                remaining.length === 0
                  ? movementRejected
                    ? "REJECTED"
                    : syncResult
                  : hasRemainingRejected
                    ? "REJECTED"
                    : undefined,
              completed_at:
                remaining.length === 0 || hasRemainingRejected
                  ? completedAt
                  : undefined,
              last_error: hasRemainingRejected
                ? "Gesture ainda possui operações rejeitadas"
                : undefined,
              operation_results: mergeOperationAudit(
                current.operation_results ?? gesture.operation_results,
                genericPlan.audits,
              ),
            });
            ackCommitted = true;
          },
        );
        await recordAcknowledgementIfCommitted(
          ackCommitted,
          gesture.client_tx_id,
          gesture.fazenda_id,
        );

        if (refreshTables.size > 0) {
          try {
            const animalId = ackCommitted
              ? selectPostAckAnimalObservation(
                  gesture,
                  queuedOps,
                  result.results,
                )
              : null;
            await pullDataForFarm(
              gesture.fazenda_id,
              Array.from(refreshTables),
              {
                mode: getReconciliationPullMode(gesture.fazenda_id),
                ...(hasAnimalInsert ? { tableModes: { animais: "merge" as const } } : {}),
                ...(animalId
                  ? {
                      tableModes: { animais: "merge" as const },
                      observations: { animais: { key: "id", ids: [animalId] } },
                      requiredAnimalIds: [animalId],
                    }
                  : {}),
              },
            );
          } catch (refreshError) {
            console.warn(
              `[sync-worker] post-sync pull failed for TX ${gesture.client_tx_id}:`,
              refreshError,
            );
          }
        }
        if (hasReproductionDetail) {
          try {
            await pullReproductionDiagnosisState(gesture.fazenda_id, {
              ignorePendingClientTxId: gesture.client_tx_id,
            });
          } catch (refreshError) {
            console.warn(
              `[sync-worker] post-sync reproduction pull failed for TX ${gesture.client_tx_id}:`,
              refreshError,
            );
          }
        }
        if (agendaV2Touched) {
          try {
            await pullSanitarioAgendaV2(gesture.fazenda_id);
          } catch (refreshError) {
            console.warn(
              `[sync-worker] post-sync agenda v2 pull failed for TX ${gesture.client_tx_id}:`,
              refreshError,
            );
          }
        }

        await trackPilotMetric({
          fazendaId: gesture.fazenda_id,
          eventName: "sync_success",
          status: "success",
          entity: "sync-batch",
          quantity: ops.length,
          payload: {
            tables: Array.from(remoteTablesTouched),
            op_count: ops.length,
          },
        });

        if (import.meta.env.DEV) {
          console.debug(
            `[sync-worker] TX ${gesture.client_tx_id} synced successfully`,
          );
        }
        return;
      }

      if (
        (hasRejected || ops.every(isProtocolAdoptionOperation)) &&
        !hasCommercialPurchase &&
        (await reconcileGenericOperationResults(
          gesture,
          ops,
          result.results,
          isTerminalBlockedDependency,
        ))
      ) {
        await trackPilotMetric({
          fazendaId: gesture.fazenda_id,
          eventName: "sync_rejected",
          status: "error",
          entity: "sync-batch",
          quantity: genericPlan.rejected.length,
          reasonCode: genericPlan.rejected[0]?.result.reason_code,
          payload: {
            op_count: ops.length,
            applied_count: genericPlan.applied.length,
            rejected_count: genericPlan.rejected.length,
            retryable_count:
              genericPlan.retryable.length + genericPlan.missing.length,
          },
        });
        return;
      }

      if (hasRejected) {
        const completedAt = new Date().toISOString();
        const rejectedResults = result.results.filter(isTerminalResult);
        const rejectionSummary = rejectedResults
          .map(
            (r) => `${r.reason_code ?? "UNKNOWN"}: ${r.reason_message ?? "-"}`,
          )
          .join(" | ");

        const hasAgendaAlreadyCompletedRejection = rejectedResults.some(
          (r) => r.reason_code === AGENDA_ALREADY_COMPLETED_REASON,
        );
        const hasAgendaClosureConflictRejection = rejectedResults.some(
          (r) => r.reason_code === SANITARIO_AGENDA_CLOSURE_CONFLICT_REASON,
        );
        const isAgendaClosureOnlyGesture =
          mappedOps.length > 0 &&
          ops.every(
            (op) =>
              getRemoteTableName(op.table) === "sanitario_agenda_closures_v2",
          );
        const hasAppliedResults = result.results.some(
          (entry) =>
            entry.status === "APPLIED" || entry.status === "APPLIED_ALTERED",
        );
        const rejectionReconciliationRequirements =
          deriveReconciliationRequirements({
            fazendaId: gesture.fazenda_id,
            factualTables: hasAgendaAlreadyCompletedRejection
              ? ["agenda_itens", "eventos", "eventos_sanitario"]
              : undefined,
            agendaV2:
              hasAgendaClosureConflictRejection ||
              (isAgendaClosureOnlyGesture && hasAppliedResults),
          });

        let ackCommitted = false;
        await db.transaction(
          "rw",
          [db.queue_gestures, db.sync_reconcile_obligations],
          async () => {
            const current = await db.queue_gestures.get(gesture.client_tx_id);
            if (!current || current.status !== "SYNCING") {
              return;
            }
            if (rejectionReconciliationRequirements.length > 0) {
              await upsertReconciliationObligations(
                rejectionReconciliationRequirements.map((entry) => ({
                  ...entry,
                  origins: [
                    {
                      client_tx_id: gesture.client_tx_id,
                      client_op_ids: rejectedResults.map(
                        (result) => result.op_id,
                      ),
                    },
                  ],
                })),
              );
            }
            await db.queue_gestures.update(gesture.client_tx_id, {
              status: "REJECTED",
              sync_result: "REJECTED",
              completed_at: completedAt,
              last_error: rejectionSummary || "TX rejected by sync-batch",
            });
            ackCommitted = true;
          },
        );
        await recordAcknowledgementIfCommitted(
          ackCommitted,
          gesture.client_tx_id,
          gesture.fazenda_id,
        );
        console.warn(
          `[sync-worker] TX ${gesture.client_tx_id} rejected:`,
          rejectedResults.map((r) => ({
            op_id: r.op_id,
            reason_code: r.reason_code,
            reason_message: r.reason_message,
          })),
        );
        console.warn(
          `[sync-worker] TX ${gesture.client_tx_id} rejected (json): ${JSON.stringify(
            rejectedResults,
          )}`,
        );

        for (const res of rejectedResults) {
          const originalOp = ops.find((o) => o.client_op_id === res.op_id);
          if (!originalOp) continue;

          await db.queue_rejections.add({
            client_tx_id: gesture.client_tx_id,
            client_op_id: res.op_id,
            fazenda_id: gesture.fazenda_id,
            table: originalOp.table,
            action: originalOp.action,
            reason_code: res.reason_code,
            reason_message: res.reason_message,
            created_at: new Date().toISOString(),
          });
        }

        const appliedResults = result.results.filter(
          (r) => r.status === "APPLIED" || r.status === "APPLIED_ALTERED",
        );

        if (isAgendaClosureOnlyGesture && appliedResults.length > 0) {
          const appliedOpIds = new Set(
            appliedResults
              .map((entry) => entry.op_id)
              .filter((opId): opId is string => typeof opId === "string"),
          );
          const rejectedOpIds = new Set(
            rejectedResults
              .map((entry) => entry.op_id)
              .filter((opId): opId is string => typeof opId === "string"),
          );
          const rejectedOps = ops.filter((op) =>
            rejectedOpIds.has(op.client_op_id),
          );

          if (rejectedOps.length > 0) {
            await db.transaction(
              "rw",
              [...getAffectedStores(rejectedOps)],
              async () => {
                for (const op of [...rejectedOps].reverse()) {
                  await rollbackOpLocal(op);
                }
              },
            );
          }

          if (appliedOpIds.size > 0) {
            await db.queue_ops.bulkDelete(Array.from(appliedOpIds));
          }

          try {
            await pullSanitarioAgendaV2(gesture.fazenda_id);
          } catch (refreshError) {
            console.warn(
              `[sync-worker] partial agenda v2 reconciliation pull failed for TX ${gesture.client_tx_id}:`,
              refreshError,
            );
          }

          console.warn(
            `[sync-worker] TX ${gesture.client_tx_id} had agenda closure partial success`,
          );
          await trackPilotMetric({
            fazendaId: gesture.fazenda_id,
            eventName: "sync_rejected",
            status: "error",
            entity: "sync-batch",
            quantity: rejectedResults.length,
            reasonCode: rejectedResults[0]?.reason_code,
            payload: {
              op_count: ops.length,
              applied_count: appliedOpIds.size,
              rejected_count: rejectedResults.length,
              tables: ["sanitario_agenda_closures_v2"],
              reasons: rejectedResults.map(
                (result) => result.reason_code ?? "UNKNOWN",
              ),
            },
          });
          return;
        }

        if (!hasCommercialPurchase) {
          await db.transaction("rw", [...getAffectedStores(ops)], async () => {
            for (const op of [...ops].reverse()) {
              await rollbackOpLocal(op);
            }
          });
        }

        if (
          rejectedResults.some(
            (result) => result.reason_code === AGENDA_ALREADY_COMPLETED_REASON,
          )
        ) {
          try {
            await pullDataForFarm(
              gesture.fazenda_id,
              ["agenda_itens", "eventos", "eventos_sanitario"],
              { mode: getReconciliationPullMode(gesture.fazenda_id) },
            );
          } catch (refreshError) {
            console.warn(
              `[sync-worker] reconciliation pull failed for TX ${gesture.client_tx_id}:`,
              refreshError,
            );
          }
        }
        if (
          rejectedResults.some(
            (result) =>
              result.reason_code === SANITARIO_AGENDA_CLOSURE_CONFLICT_REASON,
          )
        ) {
          try {
            await pullSanitarioAgendaV2(gesture.fazenda_id);
          } catch (refreshError) {
            console.warn(
              `[sync-worker] agenda v2 conflict reconciliation pull failed for TX ${gesture.client_tx_id}:`,
              refreshError,
            );
          }
        }

        console.warn(
          `[sync-worker] TX ${gesture.client_tx_id} had rejections (${hasCommercialPurchase ? "local purchase preserved for conflict resolution" : "rolled back locally"})`,
        );
        await trackPilotMetric({
          fazendaId: gesture.fazenda_id,
          eventName: "sync_rejected",
          status: "error",
          entity: "sync-batch",
          quantity: rejectedResults.length,
          reasonCode: rejectedResults[0]?.reason_code,
          payload: {
            op_count: ops.length,
            reasons: rejectedResults.map(
              (result) => result.reason_code ?? "UNKNOWN",
            ),
          },
        });
        return;
      }

      throw new Error(
        "Invalid sync-batch response: no APPLIED or REJECTED statuses",
      );
    } catch (e: unknown) {
      const error = e instanceof Error ? e : new Error(String(e));

      let retryExhausted = false;
      let observedRetryCount = gesture.retry_count ?? 0;
      const isStale = await db.transaction(
        "rw",
        [db.queue_gestures],
        // fallow-ignore-next-line complexity
        async () => {
          const current = await db.queue_gestures.get(gesture.client_tx_id);
          if (
            !current ||
            current.status === "DONE" ||
            current.status === "REJECTED" ||
            current.status !== "SYNCING"
          ) {
            return true;
          }

          const retryCount = current.retry_count ?? gesture.retry_count ?? 0;
          observedRetryCount = retryCount;

          if (isNonRetryableSyncError(error.message)) {
            await db.queue_gestures.update(gesture.client_tx_id, {
              status: "ERROR",
              sync_result: "ERROR",
              completed_at: new Date().toISOString(),
              last_error: error.message,
            });
            return false;
          }

          if (isAuthSyncError(error.message)) {
            // Terminal until a valid session exists: local work is preserved and
            // recovery replays the same persisted identities after re-auth.
            await db.queue_gestures.update(gesture.client_tx_id, {
              status: "ERROR",
              sync_result: "ERROR",
              completed_at: new Date().toISOString(),
              last_error: error.message,
            });
            return false;
          }

          const isTransient = isTransientSyncError(error);
          const isRateLimited =
            error instanceof HttpSyncError && error.status === 429;

          if (isTransient && (retryCount < MAX_RETRIES || isRateLimited)) {
            const nextRetryCount = retryCount + 1;
            observedRetryCount = nextRetryCount;
            const nextAttemptAt = calculateGenericRetryAt({
              retryCount: nextRetryCount,
              retryAfterAt:
                error instanceof HttpSyncError ? error.retryAfterAt : undefined,
            });
            await db.queue_gestures.update(gesture.client_tx_id, {
              status: "PENDING",
              sync_result: undefined,
              completed_at: undefined,
              retry_count: nextRetryCount,
              next_attempt_at: new Date(nextAttemptAt).toISOString(),
              last_error: error.message,
            });
            return false;
          }

          if (!isTransient && retryCount < MAX_RETRIES) {
            observedRetryCount = retryCount + 1;
            await db.queue_gestures.update(gesture.client_tx_id, {
              status: "PENDING",
              sync_result: undefined,
              completed_at: undefined,
              retry_count: retryCount + 1,
              last_error: error.message,
            });
            return false;
          }

          retryExhausted = true;
          await db.queue_gestures.update(gesture.client_tx_id, {
            status: "ERROR",
            sync_result: "ERROR",
            completed_at: new Date().toISOString(),
            last_error: `Max retries: ${error.message}`,
          });
          return false;
        },
      );

      if (isStale) {
        return;
      }
      const failure = sanitizeDiagnosticError(e, "SYNC_FAILURE");
      const failureCode = retryExhausted ? "RETRY_EXHAUSTED" : failure.code;
      await recordGestureDiagnostic(gesture.client_tx_id, gesture.fazenda_id, {
        last_failure: {
          code: failureCode,
          cause_code: failure.code,
          observed_at: new Date().toISOString(),
          retry_count: observedRetryCount,
        },
      });
      if (isAuthSyncError(error.message)) {
        await recordGestureDiagnostic(
          gesture.client_tx_id,
          gesture.fazenda_id,
          {
            blocked: {
              code: "AUTH_UNAVAILABLE",
              observed_at: new Date().toISOString(),
            },
          },
        );
      }

      await trackPilotMetric({
        fazendaId: gesture.fazenda_id,
        eventName: "sync_error",
        status: "error",
        entity: "sync-batch",
        quantity: ops.length,
        reasonCode: failureCode,
        payload: {
          op_count: ops.length,
          client_tx_id: gesture.client_tx_id,
          client_op_ids: ops.map((op) => op.client_op_id),
          cause_code: failure.code,
          retry_count: observedRetryCount,
        },
      });
    }
  });
}

async function runOwnedSyncWork(): Promise<boolean> {
  const ownership = await getCurrentLocalReadOwnership();
  if (ownership.status !== "OWNED") return false;

  await runInitialOfflinePullForActiveFarmOnce();
  const activeFarmId = getActiveFarmId();
  if (activeFarmId) {
    const blocked = (await db.queue_ops.toArray()).filter(op => isMissingSanitaryAgendaDependency(op, activeFarmId));
    const obligations = blocked.length ? await listReconciliationObligations(activeFarmId) : [];
    if (blocked.length && !obligations.some(entry => entry.scope === "sanitario-v2")) {
      await upsertReconciliationObligations([{ fazendaId: activeFarmId, scope: "sanitario-v2",
        origins: blocked.map(op => ({ client_tx_id: op.client_tx_id, client_op_ids: [op.client_op_id] })) }]);
    }
  }
  await drainReconciliationObligations(activeFarmId);
  if (!startupRecoveryDone) {
    await recoverErroredGesturesOnce();
    await recoverBlockedSanitarioV2Operations("app_startup");
    await recoverStaleSyncingGesturesOnce();
    startupRecoveryDone = true;
  }
  return true;
}
