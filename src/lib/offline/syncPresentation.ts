import type { Gesture, Rejection } from "./types";

export type SyncStage =
  | "local_pending"
  | "syncing"
  | "synced"
  | "synced_altered"
  | "rejected"
  | "error"
  | "unknown";

export type SyncTone = "neutral" | "info" | "success" | "warning" | "danger";

export interface FarmSyncSummary {
  /** Attribution of a loaded snapshot; never persisted as health state. */
  fazendaId?: string;
  savedLocalCount: number;
  syncingCount: number;
  pendingCount: number;
  rejectionCount: number;
  /** Rejeições preservadas, inclusive aquelas já aplicadas em retry. */
  historicalRejectionCount?: number;
  errorCount: number;
  reconcileCount: number;
  syncedAlteredCount: number;
  lastCompletedAt?: string;
  lastCompletedStage: SyncStage | null;
}

export function selectFarmSyncSummary(
  summary: FarmSyncSummary | undefined,
  fazendaId: string | null | undefined,
): FarmSyncSummary | undefined {
  return fazendaId && summary?.fazendaId === fazendaId ? summary : undefined;
}

export function getFarmSyncHealth(summary?: FarmSyncSummary): {
  tone: "success" | "warning" | "info" | "danger";
  label: string;
  stage:
    | "checking"
    | "rejected"
    | "error"
    | "reconcile"
    | "syncing"
    | "pending"
    | "altered"
    | "unknown"
    | "healthy";
} {
  if (!summary)
    return {
      tone: "info",
      label: "Verificando sincronização",
      stage: "checking",
    };
  if (summary.rejectionCount > 0)
    return { tone: "danger", label: "Revisão necessária", stage: "rejected" };
  if (summary.errorCount > 0)
    return { tone: "danger", label: "Erro de sincronização", stage: "error" };
  if (summary.reconcileCount > 0)
    return {
      tone: "warning",
      label: "Reconciliação pendente",
      stage: "reconcile",
    };
  if (summary.syncingCount > 0)
    return { tone: "info", label: "Sincronizando", stage: "syncing" };
  if (summary.savedLocalCount > 0)
    return { tone: "warning", label: "Salvo localmente", stage: "pending" };
  if (summary.lastCompletedStage === "synced_altered")
    return {
      tone: "warning",
      label: "Confirmado com ajuste",
      stage: "altered",
    };
  if (!summary.lastCompletedAt || !summary.lastCompletedStage)
    return { tone: "info", label: "Sem confirmação", stage: "unknown" };
  if (summary.lastCompletedStage !== "synced")
    return { tone: "info", label: "Sem confirmação", stage: "unknown" };
  return { tone: "success", label: "Em dia", stage: "healthy" };
}

export function getGestureSyncStage(
  gesture?: Pick<Gesture, "status" | "sync_result"> | null,
): SyncStage {
  if (!gesture) return "unknown";

  if (gesture.status === "REJECTED" || gesture.sync_result === "REJECTED") {
    return "rejected";
  }

  if (gesture.status === "ERROR" || gesture.sync_result === "ERROR") {
    return "error";
  }

  if (gesture.status === "SYNCING") {
    return "syncing";
  }

  if (gesture.status === "PENDING") {
    return "local_pending";
  }

  if (gesture.sync_result === "APPLIED_ALTERED") {
    return "synced_altered";
  }

  if (gesture.status === "SYNCED" || gesture.sync_result === "APPLIED") {
    return "synced";
  }

  return "unknown";
}

export function getSyncStageLabel(stage: SyncStage): string {
  switch (stage) {
    case "local_pending":
      return "Salvo localmente";
    case "syncing":
      return "Sincronizando";
    case "synced":
      return "Sincronizado";
    case "synced_altered":
      return "Confirmado com ajuste";
    case "rejected":
      return "Rejeitado";
    case "error":
      return "Erro de sync";
    case "unknown":
      return "Confirmação desconhecida";
  }
}

export function getSyncStageTone(stage: SyncStage): SyncTone {
  switch (stage) {
    case "synced":
      return "success";
    case "syncing":
      return "info";
    case "local_pending":
    case "synced_altered":
      return "warning";
    case "rejected":
    case "error":
      return "danger";
    case "unknown":
      return "info";
  }
}

/** Reconhece apenas evidência da mesma operação, sem inferir sucesso por fila vazia. */
export function rejectionWasApplied(rejection: Rejection, gesture?: Gesture | null): boolean {
  return Boolean(
    gesture?.fazenda_id === rejection.fazenda_id &&
    gesture.client_tx_id === rejection.client_tx_id &&
    gesture.operation_results?.some((result) =>
      result.matched && result.op_id === rejection.client_op_id &&
      (result.client_op_id === undefined || result.client_op_id === rejection.client_op_id) &&
      (result.status === "APPLIED" || result.status === "APPLIED_ALTERED") &&
      (rejection.table !== "movement_v1" || result.movement_effective_result === "STATE_APPLIED")),
  );
}

/** É uma declaração humana e não uma confirmação de aplicação remota. */
export function rejectionReviewedByOperator(rejection: Rejection): boolean {
  const entry = rejection.review_history?.at(-1);
  return Boolean(entry?.action === "reviewed" && entry.no_pending_action_confirmed === true && entry.actor_id && entry.at && entry.reason?.trim());
}

export function buildFarmSyncSummary(
  gestures: Gesture[],
  rejections: number | Rejection[],
): FarmSyncSummary {
  const historicalRejectionCount = Array.isArray(rejections) ? rejections.length : rejections;
  const rejectionCount = Array.isArray(rejections)
    ? rejections.filter((rejection) => !rejectionWasApplied(rejection, gestures.find((gesture) => gesture.client_tx_id === rejection.client_tx_id)) && !rejectionReviewedByOperator(rejection)).length
    : rejections;
  const summary: FarmSyncSummary = {
    savedLocalCount: 0,
    syncingCount: 0,
    pendingCount: 0,
    rejectionCount,
    historicalRejectionCount,
    errorCount: 0,
    reconcileCount: 0,
    syncedAlteredCount: 0,
    lastCompletedStage: null,
  };

  let latestCompletedGesture: Gesture | null = null;

  for (const gesture of gestures) {
    const stage = getGestureSyncStage(gesture);

    if (stage === "local_pending") {
      summary.savedLocalCount += 1;
    }

    if (stage === "syncing") {
      summary.syncingCount += 1;
    }

    if (stage === "error") {
      summary.errorCount += 1;
    }

    if (stage === "synced_altered") {
      summary.syncedAlteredCount += 1;
    }

    if (
      gesture.completed_at &&
      (!latestCompletedGesture ||
        gesture.completed_at > (latestCompletedGesture.completed_at ?? ""))
    ) {
      latestCompletedGesture = gesture;
    }
  }

  summary.pendingCount = summary.savedLocalCount + summary.syncingCount;
  summary.lastCompletedAt = latestCompletedGesture?.completed_at;
  summary.lastCompletedStage = latestCompletedGesture
    ? getGestureSyncStage(latestCompletedGesture)
    : null;

  return summary;
}
