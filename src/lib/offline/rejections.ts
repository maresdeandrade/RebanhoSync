import { db } from "./db";
import type { Rejection } from "./types";
import { requireTenantSensitiveAccess, getCurrentLocalReadOwnership } from "./localReadBoundary";
import { sanitizeDiagnosticError } from "./syncDiagnostics";

/** Acrescenta ciência ou reabertura sem alterar a rejeição nem qualquer gesto. */
export async function appendRejectionReview(
  fazendaId: string, id: number, action: "reviewed" | "reopened", reason: string, noPendingActionConfirmed = false,
): Promise<void> {
  await requireTenantSensitiveAccess();
  const owner = await getCurrentLocalReadOwnership();
  if (owner.status !== "OWNED" || !owner.currentUserId || !reason.trim() || (action === "reviewed" && !noPendingActionConfirmed)) throw new Error("REJECTION_REVIEW_INVALID");
  await db.transaction("rw", db.queue_rejections, async () => {
    const current = await db.queue_rejections.get(id);
    if (!current || current.fazenda_id !== fazendaId) throw new Error("REJECTION_REVIEW_INVALID");
    const history = current.review_history ?? [];
    const previous = history.at(-1)?.action;
    if ((action === "reviewed" && previous === "reviewed") ||
      (action === "reopened" && previous !== "reviewed")) throw new Error("REJECTION_REVIEW_STATE_CHANGED");
    await db.queue_rejections.update(id, { review_history: [...history, {
      action, ...(action === "reviewed" ? { no_pending_action_confirmed: true as const } : {}), actor_id: owner.currentUserId, at: new Date().toISOString(), reason: reason.trim(),
    }] });
  });
}

// =========================================================
// REJECTIONS API — DLQ management for queue_rejections
// TD-001 (M0): list, export, purge (TTL), stats
//
// Design goals:
// - Index-backed queries only (no sortBy / no full scans by default)
// - Cursor pagination by created_at (DESC)
// - Purge preserves rejections linked to queued operations
// - Safe handling of missing ids / missing created_at (backfill should exist, but be defensive)
// =========================================================

const DEFAULT_BASELINE = "UNKNOWN";

// ---------------------------------------------------------
// listRejections — cursor-based pagination, DESC by created_at
// Uses compound index [fazenda_id+created_at].
// ---------------------------------------------------------

export interface ListRejectionsOpts {
  limit?: number;
  /** ISO string cursor: load items BEFORE this timestamp */
  cursorBefore?: string;
}

export interface ListRejectionsResult {
  items: Rejection[];
  nextCursor?: string;
}

export async function listRejections(
  fazendaId: string,
  opts: ListRejectionsOpts = {},
): Promise<ListRejectionsResult> {
  const limit = opts.limit ?? 20;

  const collection = opts.cursorBefore
    ? // Range: [fazendaId, ""] .. [fazendaId, cursorBefore) (exclusive upper bound)
      db.queue_rejections
        .where("[fazenda_id+created_at]")
        .between([fazendaId, ""], [fazendaId, opts.cursorBefore], true, false)
        .reverse()
    : // Full range for farm (DESC)
      db.queue_rejections
        .where("[fazenda_id+created_at]")
        .between([fazendaId, ""], [fazendaId, "\uffff"], true, true)
        .reverse();

  // +1 to detect "has more"
  const items = await collection.limit(limit + 1).toArray();
  const hasMore = items.length > limit;
  const page = hasMore ? items.slice(0, limit) : items;

  const last = page[page.length - 1];

  return {
    items: page,
    nextCursor: hasMore ? last?.created_at ?? undefined : undefined,
  };
}

// ---------------------------------------------------------
// getRejectionStats — lightweight stats via index queries
// ---------------------------------------------------------

export interface RejectionStats {
  count: number;
  oldestAt?: string;
  newestAt?: string;
}

export async function getRejectionStats(
  fazendaId?: string,
): Promise<RejectionStats> {
  if (fazendaId) {
    const range = db.queue_rejections
      .where("[fazenda_id+created_at]")
      .between([fazendaId, ""], [fazendaId, "\uffff"], true, true);

    const count = await range.count();
    if (count === 0) return { count: 0 };

    // Compound index is ASC by created_at within farm:
    // first() = oldest, last() = newest
    const [oldest, newest] = await Promise.all([range.first(), range.last()]);

    return {
      count,
      oldestAt: oldest?.created_at,
      newestAt: newest?.created_at,
    };
  }

  // Global stats: requires created_at index to exist.
  const count = await db.queue_rejections.count();
  if (count === 0) return { count: 0 };

  const [oldest, newest] = await Promise.all([
    db.queue_rejections.orderBy("created_at").first(),
    db.queue_rejections.orderBy("created_at").last(),
  ]);

  return {
    count,
    oldestAt: oldest?.created_at,
    newestAt: newest?.created_at,
  };
}

// ---------------------------------------------------------
// exportRejections — JSON envelope with Blob for download
// ---------------------------------------------------------

export interface ExportRejectionsOpts {
  since?: string;
  until?: string;
  /** override baseline for the export envelope (optional) */
  baseline?: string;
}

export async function exportRejections(
  fazendaId: string,
  opts: ExportRejectionsOpts = {},
): Promise<{ blob: Blob; filename: string }> {
  const lower = opts.since ?? "";
  const upper = opts.until ?? "\uffff";

  // Note: export is intentionally allowed to read all matching records.
  // TTL keeps the dataset bounded; UI can optionally provide since/until.
  const rejections = await db.queue_rejections
    .where("[fazenda_id+created_at]")
    .between([fazendaId, lower], [fazendaId, upper], true, true)
    .toArray();

  const envelope = {
    schema_version: 1,
    exported_at: new Date().toISOString(),
    baseline: opts.baseline ?? DEFAULT_BASELINE,
    fazenda_id: fazendaId,
    count: rejections.length,
    filters: {
      since: opts.since ?? null,
      until: opts.until ?? null,
    },
    rejections,
  };

  const json = JSON.stringify(envelope, null, 2);
  const blob = new Blob([json], { type: "application/json" });

  const dateStr = new Date().toISOString().slice(0, 10);
  const filename = `rejections_${fazendaId.slice(0, 8)}_${dateStr}_${rejections.length}.json`;

  return { blob, filename };
}

/** Local, explicit export. No records, payloads, auth material or automatic upload. */
export async function exportSyncDiagnostics(
  fazendaId: string,
  opts: ExportRejectionsOpts = {},
): Promise<{ blob: Blob; filename: string }> {
  await requireTenantSensitiveAccess();
  const owner = await getCurrentLocalReadOwnership();
  const lower = opts.since ?? "";
  const upper = opts.until ?? "\uffff";
  const [gestures, obligations] = await db.transaction("r", db.queue_gestures,
    db.sync_reconcile_obligations, async () => Promise.all([
      db.queue_gestures.where("fazenda_id").equals(fazendaId)
        .filter(gesture => gesture.created_at >= lower && gesture.created_at <= upper).toArray(),
      db.sync_reconcile_obligations.where("fazenda_id").equals(fazendaId).toArray(),
    ]));
  // Revalidate after the asynchronous read, before exposing the snapshot.
  await requireTenantSensitiveAccess();
  const currentOwner = await getCurrentLocalReadOwnership();
  if (owner.status !== "OWNED" || currentOwner.status !== "OWNED" ||
    owner.currentUserId !== currentOwner.currentUserId) throw new Error("Diagnostic export ownership changed");
  const envelope = {
    schema_version: 1, exported_at: new Date().toISOString(), baseline: opts.baseline ?? "UNKNOWN",
    fazenda_id: fazendaId, filters: { since: opts.since ?? null, until: opts.until ?? null },
    coverage: ["Latest milestones only; not retry history", "Legacy fields may be absent",
      "Pending obligations include all ages for this farm", "Logical restart only; storage must survive"],
    gestures: gestures.map(gesture => ({
      client_tx_id: gesture.client_tx_id, status: gesture.status, sync_result: gesture.sync_result,
      client_op_ids: gesture.diagnostics?.client_op_ids ?? gesture.operation_results?.filter(result => result.matched).map(result => result.op_id),
      diagnostics: gesture.diagnostics && {
        last_attempt_started_at: gesture.diagnostics.last_attempt_started_at,
        result_received_at: gesture.diagnostics.result_received_at,
        ack_installed_at: gesture.diagnostics.ack_installed_at,
        blocked: gesture.diagnostics.blocked && {
          code: "AUTH_UNAVAILABLE", observed_at: gesture.diagnostics.blocked.observed_at,
        },
        reconciliation: gesture.diagnostics.reconciliation?.map(link => ({
          key: link.key, scope: link.scope, generation_id: link.generation_id,
          required_at: link.required_at, completed_at: link.completed_at,
        })),
      },
    })),
    obligations: obligations.map(obligation => ({
      key: obligation.key, scope: obligation.scope, generation_id: obligation.generation_id,
      diagnostics: obligation.diagnostics && {
        origins: obligation.diagnostics.origins.map(origin => ({
          client_tx_id: origin.client_tx_id, client_op_ids: origin.client_op_ids,
        })),
        drain_attempts: obligation.diagnostics.drain_attempts,
        last_attempt_at: obligation.diagnostics.last_attempt_at,
        last_error_at: obligation.diagnostics.last_error_at,
        last_error: obligation.diagnostics.last_error && sanitizeDiagnosticError(
          new Error(obligation.diagnostics.last_error.message),
        ),
      },
    })),
  };
  return { blob: new Blob([JSON.stringify(envelope, null, 2)], { type: "application/json" }),
    filename: `sync_diagnostics_${fazendaId.slice(0, 8)}.json` };
}

// ---------------------------------------------------------
// purgeRejections — TTL-based deletion with optional dryRun
// Uses primaryKeys() (lighter than toArray()).
// ---------------------------------------------------------

export interface PurgeRejectionsOpts {
  fazendaId?: string;
  olderThanDays: number;
  dryRun?: boolean;
}

export interface PurgeRejectionsResult {
  deletedCount: number;
  oldestRemainingAt?: string;
}

// A operação retida ainda depende da rejeição para revisão e reabertura.
async function removeAvailable(
  candidates: ReturnType<typeof db.queue_rejections.toCollection>,
  dryRun = false,
) {
  const pending = new Set(await db.queue_ops.toCollection().primaryKeys());
  const removable = await candidates.filter(row => !pending.has(row.client_op_id)).primaryKeys();
  if (!dryRun && removable.length) await db.queue_rejections.bulkDelete(removable);
  return removable.length;
}

export async function removeRejection(farm: string, id: number) {
  await requireTenantSensitiveAccess();
  return db.transaction("rw", db.queue_rejections, db.queue_ops, async () =>
    (await removeAvailable(db.queue_rejections.where("id").equals(id).filter(row => row.fazenda_id === farm))) === 1);
}

export async function purgeRejections(
  opts: PurgeRejectionsOpts,
): Promise<PurgeRejectionsResult> {
  const cutoffISO = new Date(
    Date.now() - opts.olderThanDays * 24 * 60 * 60 * 1000,
  ).toISOString();

  const deletedCount = await db.transaction("rw", db.queue_rejections, db.queue_ops, async () => {
    const candidates = opts.fazendaId
      ? db.queue_rejections.where("[fazenda_id+created_at]")
          .between([opts.fazendaId, ""], [opts.fazendaId, cutoffISO], true, false)
      : db.queue_rejections.where("created_at").below(cutoffISO);
    return removeAvailable(candidates, opts.dryRun);
  });

  // Find oldest remaining record (use indexes)
  let oldestRemainingAt: string | undefined;
  if (opts.fazendaId) {
    const oldest = await db.queue_rejections
      .where("[fazenda_id+created_at]")
      .between([opts.fazendaId, ""], [opts.fazendaId, "\uffff"], true, true)
      .first();
    oldestRemainingAt = oldest?.created_at;
  } else {
    const oldest = await db.queue_rejections.orderBy("created_at").first();
    oldestRemainingAt = oldest?.created_at;
  }

  return { deletedCount, oldestRemainingAt };
}

// ---------------------------------------------------------
// triggerDownload — browser helper to save Blob as file
// ---------------------------------------------------------

export function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
