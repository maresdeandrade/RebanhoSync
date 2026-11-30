import { db } from "./db";
import { upsertReconciliationObligations } from "./reconciliationObligations";
import { supabase } from "@/lib/supabase";
import { canonicalMovementJson } from "./movementDigest";
import type { Gesture, Operation, SyncOperationResult } from "./types";

export async function recordLotPastureResults(gesture: Gesture, ops: Operation[], results: SyncOperationResult[]) {
  await db.transaction("rw", [db.queue_ops, db.queue_gestures, db.sync_reconcile_obligations], async () => {
    const audits = (await db.queue_gestures.get(gesture.client_tx_id))?.operation_results ?? [];
    const terminal: string[] = [];
    for (const op of ops) {
      const result = results.find(row => row.op_id === op.client_op_id);
      if (!result || result.status === "RETRYABLE") {
        await db.queue_ops.update(op.client_op_id, { sync_state: "RETRYABLE", retry_count: (op.retry_count ?? 0) + 1, next_attempt_at: new Date(Date.now() + 5000).toISOString() });
        continue;
      }
      const identity = result.operation_identity;
      const expected = { fazenda_id: gesture.fazenda_id, event_id: op.record.event_id, client_op_id: op.client_op_id, client_tx_id: op.client_tx_id };
      if (!identity || op.record.fazenda_id !== gesture.fazenda_id || Object.entries(expected).some(([key, value]) => identity[key as keyof typeof identity] !== value)) throw new Error("LOT_PASTURE_RECEIPT_IDENTITY_MISMATCH");
      if (!["APPLIED", "CONFLICT", "REJECTED"].includes(result.status)) throw new Error("LOT_PASTURE_RESULT_INVALID");
      const receipt = result.canonical_result;
      if (result.status === "APPLIED" && (!receipt || receipt.status !== "STATE_APPLIED")) throw new Error("LOT_PASTURE_RECEIPT_REQUIRED");
      if (receipt?.status === "STATE_APPLIED" && result.status !== "APPLIED") throw new Error("LOT_PASTURE_RESULT_INVALID");
      if (receipt?.status === "PROJECTION_CONFLICT" && result.status !== "CONFLICT") throw new Error("LOT_PASTURE_RESULT_INVALID");
      if (receipt && ["STATE_APPLIED", "PROJECTION_CONFLICT"].includes(String(receipt.status)) && (receipt.lote_id !== op.record.lote_id || Object.entries(expected).some(([key, value]) => receipt[key] !== value))) throw new Error("LOT_PASTURE_RECEIPT_IDENTITY_MISMATCH");
      await db.queue_ops.update(op.client_op_id, { movement_result: op.movement_result ?? result, sync_state: "RECONCILE", next_attempt_at: undefined });
      if (!audits.some(row => row.op_id === op.client_op_id)) audits.push({ ...result, matched: true, recorded_at: new Date().toISOString() });
      terminal.push(op.client_op_id);
    }
    if (terminal.length) await upsertReconciliationObligations([{ fazendaId: gesture.fazenda_id, scope: "lot-pasture-v1", origins: [{ client_tx_id: gesture.client_tx_id, client_op_ids: terminal }] }]);
    await db.queue_gestures.update(gesture.client_tx_id, { status: "PENDING", operation_results: audits });
  });
}

type Row = Record<string, unknown>;
function asRow(value: unknown): Row | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : null;
}

function version(value: unknown): bigint {
  if ((typeof value === "number" && !Number.isSafeInteger(value)) || !/^(0|[1-9][0-9]*)$/.test(String(value))) throw new Error("LOT_PASTURE_VERSION_UNSAFE");
  return BigInt(String(value));
}

function verifySnapshot(farm: string, op: Operation, value: unknown) {
  const snapshot = asRow(value), lot = asRow(snapshot?.lote), event = asRow(snapshot?.evento), detail = asRow(snapshot?.detalhe), ledger = asRow(snapshot?.recibo);
  const occupations = snapshot?.ocupacoes;
  if (!snapshot || snapshot.fazenda_id !== farm || !lot || lot.id !== op.record.lote_id || lot.fazenda_id !== farm || !Array.isArray(occupations)) throw new Error("LOT_PASTURE_SNAPSHOT_INCOMPLETE");
  if (occupations.some(item => !asRow(item) || item.fazenda_id !== farm || item.lote_id !== op.record.lote_id || typeof item.id !== "string")) throw new Error("LOT_PASTURE_SNAPSHOT_INVALID");
  const open = occupations.filter(item => item.status === "aberta" && !item.deleted_at);
  const outcome = String(op.movement_result?.canonical_result?.status ?? op.movement_result?.status);
  if (open.length > 1 || (lot.pasto_id == null ? open.length !== 0 : (open.length === 1 && open[0].pasto_id !== lot.pasto_id) || (open.length === 0 && outcome === "STATE_APPLIED"))) throw new Error("LOT_PASTURE_SNAPSHOT_CONFLICT");
  if (["STATE_APPLIED", "PROJECTION_CONFLICT"].includes(outcome)) {
    const command = Object.fromEntries(Object.entries(op.record).filter(([key]) => key !== "domain" && key !== "command"));
    const receipt = asRow(ledger?.receipt);
    if (!ledger || !asRow(ledger.command) || canonicalMovementJson(ledger.command) !== canonicalMovementJson(command) || !receipt ||
      receipt.status !== outcome || receipt.event_id !== op.record.event_id || receipt.client_op_id !== op.client_op_id ||
      receipt.client_tx_id !== op.client_tx_id || receipt.fazenda_id !== farm || receipt.lote_id !== op.record.lote_id ||
      !event || event.id !== op.record.event_id || event.fazenda_id !== farm || event.lote_id !== op.record.lote_id ||
      !detail || detail.evento_id !== op.record.event_id || detail.fazenda_id !== farm || detail.from_lote_id !== op.record.lote_id || detail.to_lote_id !== op.record.lote_id ||
      detail.from_pasto_id !== op.record.from_pasto_id || detail.to_pasto_id !== op.record.to_pasto_id) throw new Error("LOT_PASTURE_RECEIPT_UNOBSERVED");
    if (lot.pasture_movement_version == null || receipt.version_after == null || version(lot.pasture_movement_version) < version(receipt.version_after)) throw new Error("LOT_PASTURE_VERSION_UNOBSERVED");
  } else if (outcome !== "REJECTED" || ledger || event || detail) {
    throw new Error("LOT_PASTURE_IDENTITY_REVIEW_REQUIRED");
  }
  return { lot, event, detail, occupations, outcome };
}

export async function reconcileLotPastureForFarm(farm: string) {
  const key = `${farm}:lot-pasture-v1`;
  const captured = await db.transaction("r", [db.queue_ops, db.sync_reconcile_obligations, db.state_lotes], async () => {
    const ops = (await db.queue_ops.toArray()).filter(op => op.table === "movement_lot_pasture_v1" && op.record.fazenda_id === farm && op.sync_state === "RECONCILE");
    return { obligation: await db.sync_reconcile_obligations.get(key), ops, lots: await Promise.all(ops.map(op => db.state_lotes.get(String(op.record.lote_id)))) };
  });
  if (!captured.obligation || captured.ops.length === 0) throw new Error("LOT_PASTURE_RECONCILIATION_PENDING");
  const snapshots = await Promise.all(captured.ops.map(async op => {
    const response = await supabase.rpc("lot_pasture_reconciliation_snapshot_v1", { p_farm: farm, p_lot: op.record.lote_id, p_event: op.record.event_id });
    if (response.error) throw response.error;
    return verifySnapshot(farm, op, response.data);
  }));
  await db.transaction("rw", [db.queue_ops, db.queue_gestures, db.queue_rejections, db.sync_reconcile_obligations, db.state_lotes, db.state_pasto_ocupacoes, db.event_eventos, db.event_eventos_movimentacao], async () => {
    const obligation = await db.sync_reconcile_obligations.get(key);
    if (obligation?.generation_id !== captured.obligation?.generation_id) throw new Error("LOT_PASTURE_ACK_CHANGED");
    const pending = await db.queue_ops.toArray();
    for (const [index, original] of captured.ops.entries()) {
      const op = await db.queue_ops.get(original.client_op_id), snapshot = snapshots[index];
      if (!op || op.sync_state !== "RECONCILE" || canonicalMovementJson(op.record) !== canonicalMovementJson(original.record) || JSON.stringify(op.movement_result) !== JSON.stringify(original.movement_result)) throw new Error("LOT_PASTURE_ACK_CHANGED");
      const lotId = String(op.record.lote_id);
      const occupiedIds = new Set((await db.state_pasto_ocupacoes.where("[fazenda_id+lote_id]").equals([farm, lotId]).toArray()).map(row => row.id));
      const other = pending.some(candidate => candidate.client_op_id !== op.client_op_id && candidate.record?.fazenda_id === farm &&
        candidate.sync_state !== "REJECTED" &&
        ((candidate.table === "movement_lot_pasture_v1" && candidate.record.lote_id === lotId) || (candidate.table === "lotes" && candidate.record.id === lotId) ||
         (candidate.table === "eventos" && candidate.record.lote_id === lotId && candidate.record.dominio === "movimentacao") ||
         (candidate.table === "eventos_movimentacao" && (candidate.record.from_lote_id === lotId || candidate.record.to_lote_id === lotId)) ||
         (candidate.table === "pasto_ocupacoes" && (candidate.record.lote_id === lotId || occupiedIds.has(candidate.record.id) || (op.before_snapshot?.occupation_ids ?? []).includes(candidate.record.id)))));
      if (other) throw new Error("LOT_PASTURE_NEWER_INTENT_PENDING");
      const localLot = await db.state_lotes.get(lotId);
      if (JSON.stringify(localLot) !== JSON.stringify(captured.lots[index])) throw new Error("LOT_PASTURE_LOCAL_SNAPSHOT_CHANGED");
      const localVersion = (localLot as typeof localLot & { pasture_movement_version?: string | number })?.pasture_movement_version;
      if (localVersion != null && snapshot.lot.pasture_movement_version != null && version(localVersion) > version(snapshot.lot.pasture_movement_version)) throw new Error("LOT_PASTURE_SNAPSHOT_STALE");
      await db.state_lotes.put(snapshot.lot as never);
      await db.state_pasto_ocupacoes.where("[fazenda_id+lote_id]").equals([farm, lotId]).delete();
      if (snapshot.occupations.length) await db.state_pasto_ocupacoes.bulkPut(snapshot.occupations as never[]);
      if (snapshot.event && snapshot.detail) {
        await db.event_eventos.put(snapshot.event as never);
        await db.event_eventos_movimentacao.put(snapshot.detail as never);
      } else {
        const localEvent = await db.event_eventos.get(op.record.event_id);
        const localDetail = await db.event_eventos_movimentacao.get(op.record.event_id);
        if (localEvent?.client_tx_id !== op.client_tx_id || localDetail?.client_tx_id !== op.client_tx_id) throw new Error("LOT_PASTURE_LOCAL_FACT_CHANGED");
        await db.event_eventos.delete(op.record.event_id);
        await db.event_eventos_movimentacao.delete(op.record.event_id);
      }
      const rejected = snapshot.outcome !== "STATE_APPLIED";
      if (rejected) await db.queue_rejections.add({ client_tx_id: op.client_tx_id, client_op_id: op.client_op_id, fazenda_id: farm, table: op.table, action: "INSERT", reason_code: String(op.movement_result?.reason_code ?? snapshot.outcome), reason_message: "Movimentação reconciliada; revise o conflito antes de nova intenção.", created_at: new Date().toISOString(), payload: { original_result: op.movement_result } });
      await db.queue_ops.delete(op.client_op_id);
      const remaining = await db.queue_ops.where("client_tx_id").equals(op.client_tx_id).count();
      if (!remaining) await db.queue_gestures.update(op.client_tx_id, { status: rejected ? "REJECTED" : "DONE", sync_result: rejected ? "REJECTED" : "APPLIED", completed_at: new Date().toISOString() });
    }
    if (!(await db.queue_ops.toArray()).some(op => op.table === "movement_lot_pasture_v1" && op.record.fazenda_id === farm && op.sync_state === "RECONCILE")) await db.sync_reconcile_obligations.delete(key);
  });
}
