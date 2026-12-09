import { supabase } from "@/lib/supabase";
import { db } from "./db";
import { buildReproductionCommandOperation } from "./reproductionCommand";
import { matchesReproductionEvent, matchesReproductionFacts } from "./reproductionReconciliation";
import type { Gesture, Operation } from "./types";

const sameJson = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const rowContains = (row: unknown, expected: Record<string, unknown>) => {
  if (!row || typeof row !== "object" || Array.isArray(row)) return false;
  return Object.entries(expected).every(([key, value]) => sameJson((row as Record<string, unknown>)[key], value));
};

/** Convert only a complete legacy pair whose remote identity is proven absent. */
export async function recoverLegacyReproductionGesture(gesture: Gesture): Promise<boolean> {
  const ops = await db.queue_ops.where("client_tx_id").equals(gesture.client_tx_id).toArray();
  const events = ops.filter(op => op.table === "eventos" && op.action === "INSERT" && op.record?.dominio === "reproducao");
  const details = ops.filter(op => op.table === "eventos_reproducao" && op.action === "INSERT");
  if (events.length > 1 || details.length > 1 || (!events.length && !details.length) || [...events, ...details].some(op => op.sync_state === "REJECTED")) return false;
  const eventId = events[0]?.record?.id ?? details[0]?.record?.evento_id;
  if (typeof eventId !== "string") return false;
  const localEvent = await db.event_eventos.get(eventId), localDetail = await db.event_eventos_reproducao.get(eventId);
  if (!localEvent || !localDetail || typeof localEvent.client_op_id !== "string" || typeof localDetail.client_op_id !== "string") return false;
  const eventOp: Operation = events[0] ?? { table: "eventos", action: "INSERT", client_tx_id: gesture.client_tx_id, client_op_id: localEvent.client_op_id, created_at: gesture.created_at, record: localEvent };
  const detailOp: Operation = details[0] ?? { table: "eventos_reproducao", action: "INSERT", client_tx_id: gesture.client_tx_id, client_op_id: localDetail.client_op_id, created_at: gesture.created_at, record: localDetail };
  let command: Operation;
  try { command = buildReproductionCommandOperation([eventOp, detailOp], gesture.fazenda_id); }
  catch { return false; }
  const event = command.record.event;
  if (typeof event.animal_id !== "string" || typeof event.id !== "string") return false;
  const { data, error } = await supabase.rpc("reproduction_reconciliation_snapshot_v1", { p_farm: gesture.fazenda_id, p_event: event.id, p_animal: event.animal_id });
  if (error) throw error;
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const snapshot = data as Record<string, unknown>, animal = snapshot.animal as Record<string, unknown> | null;
  if (snapshot.fazenda_id !== gesture.fazenda_id || !animal || animal.id !== event.animal_id || animal.fazenda_id !== gesture.fazenda_id ||
      !["evento", "detalhe", "recibo"].every(key => Object.prototype.hasOwnProperty.call(snapshot, key)) || snapshot.recibo !== null) return false;
  const absent = snapshot.evento === null && snapshot.detalhe === null;
  const confirmed = matchesReproductionFacts(gesture.fazenda_id, event, command.record.detail, snapshot.evento, snapshot.detalhe);
  const partial = snapshot.detalhe === null && details.length === 1 && typeof event.client_id === "string" && typeof event.client_recorded_at === "string" && matchesReproductionEvent(gesture.fazenda_id, event, snapshot.evento);
  if (!absent && !confirmed && !partial) return false;
  if (absent && (events.length !== 1 || details.length !== 1)) return false;
  const factualIds = [eventOp.client_op_id, detailOp.client_op_id];
  const conflictsWithObservation = (result: { op_id: string; status: string }) => factualIds.includes(result.op_id) &&
    (result.status !== "APPLIED" || (!confirmed && !(partial && result.op_id === eventOp.client_op_id)));
  if (gesture.operation_results?.some(conflictsWithObservation)) return false;
  return db.transaction("rw", [db.queue_ops, db.queue_gestures, db.event_eventos, db.event_eventos_reproducao], async () => {
    const currentGesture = await db.queue_gestures.get(gesture.client_tx_id);
    const current = await db.queue_ops.where("client_tx_id").equals(gesture.client_tx_id).toArray();
    if (!currentGesture || currentGesture.fazenda_id !== gesture.fazenda_id || !sameJson(current, ops) ||
        currentGesture.operation_results?.some(conflictsWithObservation) ||
        !rowContains(await db.event_eventos.get(event.id), eventOp.record) || !rowContains(await db.event_eventos_reproducao.get(event.id), detailOp.record)) return false;
    if (confirmed) {
      if (!matchesReproductionFacts(gesture.fazenda_id, event, command.record.detail,
        await db.event_eventos.get(event.id), await db.event_eventos_reproducao.get(event.id))) return false;
      const audits = [...(currentGesture.operation_results ?? [])];
      for (const factual of [eventOp, detailOp]) {
        const index = audits.findIndex(item => item.op_id === factual.client_op_id);
        const audit = { op_id: factual.client_op_id, status: "APPLIED" as const, matched: true, recorded_at: new Date().toISOString(), reproduction_legacy_confirmed: true,
          operation_identity: { fazenda_id: gesture.fazenda_id, event_id: event.id, client_tx_id: gesture.client_tx_id, client_op_id: factual.client_op_id } };
        if (index < 0) audits.push(audit); else audits[index] = { ...audits[index], ...audit };
      }
      await db.event_eventos.put(snapshot.evento as never);
      await db.event_eventos_reproducao.put(snapshot.detalhe as never);
      await db.queue_ops.bulkDelete(factualIds);
      const remaining = await db.queue_ops.where("client_tx_id").equals(gesture.client_tx_id).count();
      await db.queue_gestures.update(gesture.client_tx_id, { operation_results: audits, status: remaining ? "PENDING" : "DONE", sync_result: remaining ? undefined : "APPLIED", completed_at: remaining ? undefined : new Date().toISOString(), last_error: undefined });
      return true;
    }
    const all = await db.queue_ops.toArray();
    const others = all.filter(op => op.client_tx_id !== gesture.client_tx_id && op.record?.fazenda_id === gesture.fazenda_id &&
      ((op.table === "reproduction_v1" && op.record?.event?.animal_id === event.animal_id) || (op.table === "eventos" && op.record?.dominio === "reproducao" && op.record?.animal_id === event.animal_id)));
    if (others.some(op => op.created_at === eventOp.created_at || (op.table === "eventos" && op.created_at < eventOp.created_at))) return false;
    command.reproduction_predecessors = others.filter(op => op.table === "reproduction_v1" && op.created_at < eventOp.created_at)
      .map(op => ({ client_tx_id: op.client_tx_id, client_op_id: op.client_op_id, event_id: String(op.record.event.id) }));
    for (const later of others.filter(op => op.table === "reproduction_v1" && op.created_at > eventOp.created_at)) {
      const predecessors = (later.reproduction_predecessors ?? []).filter(item =>
        !(item.client_tx_id === gesture.client_tx_id && item.event_id === event.id && item.client_op_id === detailOp.client_op_id));
      if (!predecessors.some(item => item.client_op_id === command.client_op_id)) predecessors.push({ client_tx_id: command.client_tx_id, client_op_id: command.client_op_id, event_id: event.id });
      await db.queue_ops.update(later.client_op_id, { reproduction_predecessors: predecessors });
    }
    command.op_order = eventOp.op_order;
    command.reproduction_legacy = true;
    await db.queue_ops.delete(detailOp.client_op_id);
    await db.queue_ops.put(command);
    await db.queue_gestures.update(gesture.client_tx_id, { status: "PENDING", last_error: undefined, completed_at: undefined });
    return true;
  });
}
