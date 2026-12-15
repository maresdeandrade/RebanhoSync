import { supabase } from "@/lib/supabase";
import { reproductiveInstantKey } from "@/lib/reproduction/status";
import { db } from "./db";
import { canonicalMovementJson } from "./movementDigest";
import { upsertReconciliationObligations } from "./reconciliationObligations";
import type { Gesture, Operation, SyncOperationResult } from "./types";

type Row = Record<string, unknown>;
const row = (value: unknown): Row | null => value && typeof value === "object" && !Array.isArray(value) ? value as Row : null;
const same = (left: unknown, right: unknown) => canonicalMovementJson(JSON.parse(JSON.stringify(left ?? null))) === canonicalMovementJson(JSON.parse(JSON.stringify(right ?? null)));
const identityOf = (farm: string, op: Operation) => ({ fazenda_id: farm, event_id: op.record.event?.id, client_op_id: op.client_op_id, client_tx_id: op.client_tx_id });
const matchesIdentity = (value: unknown, identity: Row) => {
  const candidate = row(value);
  return !!candidate && Object.entries(identity).every(([key, expected]) => candidate[key] === expected);
};
function fieldsMatch(actual: Row, expected: Row, fields: string[]) {
  return fields.every(key => {
    const left = actual[key], right = expected[key];
    if ((key === "occurred_at" || key === "client_recorded_at") && typeof left === "string" && typeof right === "string")
      return reproductiveInstantKey(left) !== null && reproductiveInstantKey(left) === reproductiveInstantKey(right);
    return same(left, right);
  });
}

/** Install a matched receipt and durable pull obligation before acknowledging it. */
export async function recordCalfJourneyResults(gesture: Gesture, ops: Operation[], results: SyncOperationResult[]) {
  if (ops.length !== 1 || ops[0].table !== "calf_journey_v1") throw new Error("CALF_JOURNEY_BATCH_INVALID");
  const op = ops[0], result = results.find(item => item.op_id === op.client_op_id);
  await db.transaction("rw", [db.queue_ops, db.queue_gestures, db.sync_reconcile_obligations], async () => {
    const current = await db.queue_ops.get(op.client_op_id);
    if (!current || current.client_tx_id !== gesture.client_tx_id || !same(current.record, op.record)) throw new Error("CALF_JOURNEY_ACK_CHANGED");
    if (!result || result.status === "RETRYABLE") {
      if (!current.calf_journey_result) await db.queue_ops.update(op.client_op_id, { sync_state: "RETRYABLE", retry_count: (current.retry_count ?? 0) + 1,
        next_attempt_at: new Date(Date.now() + 5000).toISOString() });
      await db.queue_gestures.update(gesture.client_tx_id, { status: "PENDING" });
      return;
    }
    const identity = identityOf(gesture.fazenda_id, op);
    if (op.record.fazenda_id !== gesture.fazenda_id || !matchesIdentity(result.operation_identity, identity) ||
        !["APPLIED", "CONFLICT", "REJECTED"].includes(result.status) ||
        (result.status === "APPLIED" && (!matchesIdentity(result.canonical_result, identity) || result.canonical_result?.status !== "APPLIED")))
      throw new Error("CALF_JOURNEY_RECEIPT_IDENTITY_MISMATCH");
    const effective = current.calf_journey_result ?? result;
    await db.queue_ops.update(op.client_op_id, { calf_journey_result: effective, sync_state: "RECONCILE", next_attempt_at: undefined });
    await upsertReconciliationObligations([{ fazendaId: gesture.fazenda_id, scope: "calf-journey-v1",
      origins: [{ client_tx_id: gesture.client_tx_id, client_op_ids: [op.client_op_id] }] }]);
    const audits = (await db.queue_gestures.get(gesture.client_tx_id))?.operation_results ?? [];
    const audit = { ...effective, matched: true, recorded_at: new Date().toISOString() };
    const index = audits.findIndex(item => item.op_id === op.client_op_id);
    if (index < 0) audits.push(audit); else audits[index] = audit;
    await db.queue_gestures.update(gesture.client_tx_id, { status: "PENDING", operation_results: audits });
  });
}

function verifySnapshot(farm: string, op: Operation, value: unknown) {
  const snapshot = row(value), event = row(snapshot?.event), animal = row(snapshot?.animal), agenda = row(snapshot?.agenda), ledger = row(snapshot?.receipt);
  const initial = op.record.command === "apply_calf_initial_weight";
  const firstWeight = initial && op.record.event?.payload?.fase === "neonatal";
  const detail = row(op.record.event?.dominio === "pesagem" ? snapshot?.weight : snapshot?.nutrition);
  const command = Object.fromEntries(Object.entries(op.record).filter(([key]) => key !== "domain" && key !== "command"));
  if (!snapshot || snapshot.fazenda_id !== farm || !animal || animal.fazenda_id !== farm || animal.id !== op.record.event?.animal_id ||
      (!initial && (!agenda || agenda.fazenda_id !== farm || agenda.id !== op.record.agenda_id))) throw new Error("CALF_JOURNEY_SNAPSHOT_INCOMPLETE");
  const outcome = op.calf_journey_result?.status;
  if (!["APPLIED", "CONFLICT", "REJECTED"].includes(String(outcome))) throw new Error("CALF_JOURNEY_RESULT_INVALID");
  if (ledger) {
    const receipt = row(ledger.receipt), identity = identityOf(farm, op);
    if (!same(ledger.command, command) || !matchesIdentity(receipt, identity) || receipt?.status !== "APPLIED" ||
        !event || event.fazenda_id !== farm || event.deleted_at != null ||
        !fieldsMatch(event, op.record.event, ["id", "dominio", "animal_id", "lote_id", "source_task_id", "observacoes", "occurred_at", "payload", "client_id", "client_op_id", "client_tx_id", "client_recorded_at"]) ||
        !detail || detail.fazenda_id !== farm || detail.deleted_at != null ||
        !fieldsMatch(detail, op.record.detail, ["evento_id", "payload", "client_id", "client_op_id", "client_tx_id", "client_recorded_at",
          ...(op.record.event.dominio === "pesagem" ? ["peso_kg"] : ["alimento_nome", "quantidade_kg"])]) ||
        (!initial && (agenda?.status !== "concluido" || agenda.source_evento_id !== op.record.event.id)) ||
        (firstWeight && (row(row(animal.payload)?.neonatal_setup)?.initial_weight_event_id !== op.record.event.id ||
          row(row(animal.payload)?.neonatal_setup)?.initial_weight_kg !== op.record.detail.peso_kg)))
      throw new Error("CALF_JOURNEY_RECEIPT_UNOBSERVED");
    if (op.record.movement) {
      const movementEvent = row(snapshot.movement_event), movementDetail = row(snapshot.movement_detail), movementReceipt = row(receipt.movement_receipt);
      const localMovement = op.calf_journey_local_ops?.find(item => item.table === "movement_v1");
      if (!movementEvent || !movementDetail || !movementReceipt || movementReceipt.status !== "STATE_APPLIED" ||
          movementReceipt.event_id !== op.record.movement.event_id || movementReceipt.command_digest !== localMovement?.command_digest ||
          movementEvent.id !== op.record.movement.event_id || movementEvent.fazenda_id !== farm || movementEvent.animal_id !== animal.id ||
          movementDetail.evento_id !== movementEvent.id || movementDetail.fazenda_id !== farm ||
          movementDetail.from_lote_id !== op.record.movement.from_lote_id || movementDetail.to_lote_id !== op.record.movement.to_lote_id)
        throw new Error("CALF_JOURNEY_MOVEMENT_UNOBSERVED");
    }
    return { outcome: "APPLIED" as const, snapshot, event, detail, animal, agenda, receipt };
  }
  if (outcome === "APPLIED" || event || detail) throw new Error("CALF_JOURNEY_IDENTITY_REVIEW_REQUIRED");
  return { outcome: "REJECTED" as const, snapshot, event, detail, animal, agenda, receipt: null };
}

function references(value: unknown, ids: Set<string>): boolean {
  if (typeof value === "string") return ids.has(value);
  if (Array.isArray(value)) return value.some(item => references(item, ids));
  const object = row(value);
  return !!object && Object.values(object).some(item => references(item, ids));
}

/** Reconcile only while local optimistic effects still match the saved snapshot. */
export async function reconcileCalfJourneyForFarm(farm: string) {
  const key = `${farm}:calf-journey-v1`;
  const captured = await db.transaction("r", [db.queue_ops, db.sync_reconcile_obligations], async () => ({
    obligation: await db.sync_reconcile_obligations.get(key),
    ops: (await db.queue_ops.toArray()).filter(op => op.table === "calf_journey_v1" && op.record.fazenda_id === farm && op.sync_state === "RECONCILE"),
  }));
  if (!captured.obligation || !captured.ops.length) throw new Error("CALF_JOURNEY_RECONCILIATION_PENDING");
  const snapshots = await Promise.all(captured.ops.map(async op => {
    const result = await supabase.rpc("calf_journey_snapshot_v1", { p_farm: farm, p_event: op.record.event.id,
      p_animal: op.record.event.animal_id, p_agenda: op.record.agenda_id ?? null });
    if (result.error) throw result.error;
    return verifySnapshot(farm, op, result.data);
  }));
  await db.transaction("rw", [db.queue_ops, db.queue_gestures, db.queue_rejections, db.sync_reconcile_obligations,
    db.event_eventos, db.event_eventos_pesagem, db.event_eventos_nutricao, db.event_eventos_movimentacao, db.state_animais, db.state_agenda_itens], async () => {
    if ((await db.sync_reconcile_obligations.get(key))?.generation_id !== captured.obligation?.generation_id) throw new Error("CALF_JOURNEY_ACK_CHANGED");
    for (const [index, original] of captured.ops.entries()) {
      const op = await db.queue_ops.get(original.client_op_id), remote = snapshots[index];
      if (!op || op.sync_state !== "RECONCILE" || !same(op.record, original.record) || !same(op.calf_journey_result, original.calf_journey_result) ||
          !same(op.calf_journey_local_snapshot, original.calf_journey_local_snapshot) || !same(op.calf_journey_local_ops, original.calf_journey_local_ops))
        throw new Error("CALF_JOURNEY_ACK_CHANGED");
      const saved = op.calf_journey_local_snapshot, eventId = String(op.record.event.id), movementId = op.record.movement?.event_id as string | undefined;
      const initial = op.record.command === "apply_calf_initial_weight";
      const firstWeight = initial && op.record.event?.payload?.fase === "neonatal";
      const localEvent = await db.event_eventos.get(eventId), localDetail = op.record.event.dominio === "pesagem"
        ? await db.event_eventos_pesagem.get(eventId) : await db.event_eventos_nutricao.get(eventId);
      const localAgenda = initial ? null : await db.state_agenda_itens.get(op.record.agenda_id), localAnimal = await db.state_animais.get(op.record.event.animal_id);
      const movementEvent = movementId ? await db.event_eventos.get(movementId) : null;
      const movementDetail = movementId ? await db.event_eventos_movimentacao.get(movementId) : null;
      if (!saved || !same(localEvent, saved.event) || !same(localDetail, saved.detail) || !same(localAgenda, saved.agenda) ||
          ((firstWeight || op.record.event.dominio === "nutricao") && !same(localAnimal, saved.animal)) ||
          (movementId && (!same(movementEvent, saved.movement_event) || !same(movementDetail, saved.movement_detail))))
        throw new Error("CALF_JOURNEY_LOCAL_EFFECT_CHANGED");
      if (remote.outcome === "APPLIED") {
        await db.event_eventos.put(remote.event as never);
        if (op.record.event.dominio === "pesagem") await db.event_eventos_pesagem.put(remote.detail as never);
        else await db.event_eventos_nutricao.put(remote.detail as never);
        if (!initial) await db.state_agenda_itens.put(remote.agenda as never);
        const pendingInitialMovement = firstWeight && (await db.queue_ops.toArray()).some(other =>
          other.table === "movement_v1" && other.sync_state !== "REJECTED" && other.record?.fazenda_id === farm &&
          other.record?.subject_id === op.record.event.animal_id);
        // The independent movement has already projected a local destination.
        // Its own receipt/pull will install the server animal once it converges.
        if ((firstWeight && !pendingInitialMovement) || op.record.event.dominio === "nutricao") await db.state_animais.put(remote.animal as never);
        if (movementId) {
          await db.event_eventos.put(remote.snapshot.movement_event as never);
          await db.event_eventos_movimentacao.put(remote.snapshot.movement_detail as never);
        }
        if (op.calf_journey_result?.status !== "APPLIED") {
          const gesture = await db.queue_gestures.get(op.client_tx_id);
          const audits = gesture?.operation_results ?? [];
          const audit = { op_id: op.client_op_id, status: "APPLIED" as const, operation_identity: identityOf(farm, op),
            canonical_result: remote.receipt ?? undefined, matched: true, recorded_at: new Date().toISOString() };
          const position = audits.findIndex(item => item.op_id === op.client_op_id);
          if (position < 0) audits.push(audit); else audits[position] = audit;
          await db.queue_gestures.update(op.client_tx_id, { operation_results: audits });
        }
        await db.queue_ops.delete(op.client_op_id);
      } else {
        const ids = new Set([...(initial ? [] : [String(op.record.agenda_id)]), String(op.record.event.animal_id), eventId, ...(movementId ? [movementId] : [])]);
        if ((await db.queue_ops.toArray()).some(other => other.client_tx_id !== op.client_tx_id && other.record?.fazenda_id === farm && references(other.record, ids)))
          throw new Error("CALF_JOURNEY_DEPENDENT_EFFECT_REVIEW_REQUIRED");
        await db.event_eventos.delete(eventId);
        if (op.record.event.dominio === "pesagem") await db.event_eventos_pesagem.delete(eventId);
        else await db.event_eventos_nutricao.delete(eventId);
        if (movementId) { await db.event_eventos.delete(movementId); await db.event_eventos_movimentacao.delete(movementId); }
        if (!initial) await db.state_agenda_itens.put(remote.agenda as never);
        const independentMovement = firstWeight && (await db.queue_ops.toArray()).some(other => other.client_tx_id === op.client_tx_id &&
          other.table === "movement_v1" && other.sync_state !== "REJECTED" && other.record?.fazenda_id === farm &&
          other.record?.subject_id === op.record.event.animal_id);
        if (firstWeight || op.record.event.dominio === "nutricao") await db.state_animais.put((independentMovement
          ? { ...remote.animal, lote_id: localAnimal?.lote_id ?? null } : remote.animal) as never);
        await db.queue_ops.update(op.client_op_id, { sync_state: "REJECTED", next_attempt_at: undefined });
        await db.queue_rejections.add({ client_tx_id: op.client_tx_id, client_op_id: op.client_op_id, fazenda_id: farm,
          table: op.table, action: "INSERT", reason_code: String(op.calf_journey_result?.reason_code ?? "CALF_JOURNEY_CONFLICT"),
          reason_message: "O comando da cria foi rejeitado; revise antes de tentar novamente.", created_at: new Date().toISOString() });
      }
      const siblings = (await db.queue_ops.where("client_tx_id").equals(op.client_tx_id).toArray()).filter(other => other.client_op_id !== op.client_op_id && other.sync_state !== "REJECTED");
      if (remote.outcome === "REJECTED" && siblings.length)
        await db.queue_gestures.update(op.client_tx_id, { status: "PENDING", completed_at: undefined, last_error: "CALF_JOURNEY_REJECTED_INDEPENDENT_WORK_PENDING" });
      else if (remote.outcome === "REJECTED" || !(await db.queue_ops.where("client_tx_id").equals(op.client_tx_id).count()))
        await db.queue_gestures.update(op.client_tx_id, { status: remote.outcome === "APPLIED" ? "DONE" : "REJECTED",
          sync_result: remote.outcome === "APPLIED" ? "APPLIED" : "REJECTED", completed_at: new Date().toISOString() });
    }
    if (!(await db.queue_ops.toArray()).some(op => op.table === "calf_journey_v1" && op.record.fazenda_id === farm && op.sync_state === "RECONCILE"))
      await db.sync_reconcile_obligations.delete(key);
  });
}
