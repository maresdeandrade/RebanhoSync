import { db } from "./db";
import { upsertReconciliationObligations } from "./reconciliationObligations";
import { canonicalMovementJson } from "./movementDigest";
import { reproductiveInstantKey } from "@/lib/reproduction/status";
import { supabase } from "@/lib/supabase";
import { getLocalStoreName } from "./tableMap";
import type { Gesture, Operation, SyncOperationResult } from "./types";

type Row = Record<string, unknown>;
const asRow = (value: unknown): Row | null => value && typeof value === "object" && !Array.isArray(value) ? value as Row : null;
const eventFields = ["id", "animal_id", "lote_id", "source_task_id", "source_tx_id", "source_client_op_id", "corrige_evento_id", "occurred_at", "observacoes", "payload", "client_id", "client_op_id", "client_tx_id", "client_recorded_at", "deleted_at"] as const;
const detailFields = ["tipo", "macho_id", "payload", "client_id", "client_op_id", "client_tx_id", "client_recorded_at", "deleted_at"] as const;

function sameLocalValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => sameLocalValue(value, right[index]));
  const a = asRow(left), b = asRow(right);
  if (!a || !b) return false;
  const keys = Object.keys(a).sort(), other = Object.keys(b).sort();
  return keys.length === other.length && keys.every((key, index) => key === other[index] && sameLocalValue(a[key], b[key]));
}

function referencesAny(value: unknown, ids: ReadonlySet<string>): boolean {
  if (typeof value === "string") return ids.has(value);
  if (Array.isArray(value)) return value.some(item => referencesAny(item, ids));
  const row = asRow(value);
  return row ? Object.values(row).some(item => referencesAny(item, ids)) : false;
}

function fieldsMatch(actual: Row, expected: Row, fields: readonly string[], missingIsNull = false) {
  return fields.every(field => {
    if (expected[field] === undefined && !missingIsNull) return true;
    if ((field === "occurred_at" || field === "client_recorded_at") && typeof actual[field] === "string" && typeof expected[field] === "string") {
      const left = reproductiveInstantKey(actual[field] as string), right = reproductiveInstantKey(expected[field] as string);
      return left !== null && left === right;
    }
    const normalized = (value: unknown) => JSON.parse(JSON.stringify(value ?? null));
    return canonicalMovementJson(normalized(actual[field])) === canonicalMovementJson(normalized(expected[field]));
  });
}

export function matchesReproductionFacts(farm: string, expectedEvent: Row, expectedDetail: Row, actualEvent: unknown, actualDetail: unknown): boolean {
  const event = asRow(actualEvent), detail = asRow(actualDetail);
  return Boolean(matchesReproductionEvent(farm, expectedEvent, event) && detail && detail.fazenda_id === farm &&
    detail.evento_id === expectedEvent.id && fieldsMatch(detail, expectedDetail, detailFields, true));
}

export function matchesReproductionEvent(farm: string, expected: Row, actual: unknown): boolean {
  const event = asRow(actual);
  return Boolean(event && event.fazenda_id === farm && event.dominio === "reproducao" && fieldsMatch(event, expected, eventFields, true));
}

export function verifyReproductionSnapshot(farm: string, op: Operation, value: unknown) {
  const snapshot = asRow(value), animal = asRow(snapshot?.animal), event = asRow(snapshot?.evento), detail = asRow(snapshot?.detalhe), ledger = asRow(snapshot?.recibo);
  const inputEvent = asRow(op.record.event), inputDetail = asRow(op.record.detail);
  if (!snapshot || snapshot.fazenda_id !== farm || !inputEvent || !inputDetail || !animal || animal.id !== inputEvent.animal_id || animal.fazenda_id !== farm) throw new Error("REPRODUCTION_SNAPSHOT_INCOMPLETE");
  let outcome = op.reproduction_result?.status;
  if (!["APPLIED", "REJECTED", "CONFLICT"].includes(String(outcome))) throw new Error("REPRODUCTION_RESULT_INVALID");
  if (outcome === "APPLIED" || ledger) {
    const receipt = asRow(ledger?.receipt);
    const command = Object.fromEntries(Object.entries(op.record).filter(([key]) => key !== "domain" && key !== "command"));
    if (!ledger || !asRow(ledger.command) || canonicalMovementJson(ledger.command) !== canonicalMovementJson(command) ||
      !receipt || receipt.status !== "APPLIED" || receipt.fazenda_id !== farm || receipt.event_id !== inputEvent.id || receipt.client_op_id !== op.client_op_id || receipt.client_tx_id !== op.client_tx_id ||
      !event || event.fazenda_id !== farm || event.dominio !== "reproducao" || event.deleted_at != null ||
      !fieldsMatch(event, inputEvent, eventFields) ||
      !detail || detail.fazenda_id !== farm || detail.evento_id !== inputEvent.id || detail.deleted_at != null ||
      !fieldsMatch(detail, inputDetail, detailFields)) throw new Error("REPRODUCTION_RECEIPT_UNOBSERVED");
    outcome = "APPLIED";
  } else if (!(["REJECTED", "CONFLICT"].includes(String(outcome))) || ledger || event || detail) {
    throw new Error("REPRODUCTION_IDENTITY_REVIEW_REQUIRED");
  }
  return { animal, event, detail, outcome, receipt: asRow(ledger?.receipt) };
}

/** Install a terminal receipt and its pull obligation atomically; ACK is not convergence. */
export async function recordReproductionResults(gesture: Gesture, ops: Operation[], results: SyncOperationResult[]) {
  await db.transaction("rw", [db.queue_ops, db.queue_gestures, db.queue_rejections, db.sync_reconcile_obligations], async () => {
    const audits = (await db.queue_gestures.get(gesture.client_tx_id))?.operation_results ?? [];
    const terminal: string[] = [];
    let retryScheduled = false;
    for (const op of ops) {
      const result = results.find(row => row.op_id === op.client_op_id);
      if (!result || result.status === "RETRYABLE") {
        const current = await db.queue_ops.get(op.client_op_id);
        if (current && !current.reproduction_result && current.sync_state !== "REJECTED" && sameLocalValue(current.record, op.record)) {
          await db.queue_ops.update(op.client_op_id, { sync_state: "RETRYABLE", retry_count: (current.retry_count ?? 0) + 1, next_attempt_at: new Date(Date.now() + 5000).toISOString() });
          retryScheduled = true;
        }
        continue;
      }
      const expected = { fazenda_id: gesture.fazenda_id, event_id: op.record.event?.id, client_op_id: op.client_op_id, client_tx_id: op.client_tx_id };
      if (!result.operation_identity || op.record.fazenda_id !== gesture.fazenda_id ||
          Object.entries(expected).some(([key, value]) => result.operation_identity?.[key as keyof typeof result.operation_identity] !== value)) throw new Error("REPRODUCTION_RECEIPT_IDENTITY_MISMATCH");
      if (!["APPLIED", "CONFLICT", "REJECTED"].includes(result.status)) throw new Error("REPRODUCTION_RESULT_INVALID");
      const receipt = result.canonical_result;
      if (result.status === "APPLIED" && (!receipt || receipt.status !== "APPLIED" || Object.entries(expected).some(([key, value]) => receipt[key] !== value))) throw new Error("REPRODUCTION_RECEIPT_IDENTITY_MISMATCH");
      const current = await db.queue_ops.get(op.client_op_id);
      if (!current || !sameLocalValue(current.record, op.record)) throw new Error("REPRODUCTION_ACK_CHANGED");
      const effectiveResult = result.status === "APPLIED" ? result : current.reproduction_result ?? result;
      await db.queue_ops.update(op.client_op_id, { reproduction_result: effectiveResult, sync_state: "RECONCILE", next_attempt_at: undefined });
      if (!current.reproduction_result && ["REJECTED", "CONFLICT"].includes(result.status) && op.record.detail?.tipo === "parto" && !op.record.event?.corrige_evento_id) {
        await db.queue_rejections.add({ client_tx_id: op.client_tx_id, client_op_id: op.client_op_id, fazenda_id: gesture.fazenda_id,
          table: op.table, action: "INSERT", reason_code: String(result.reason_code ?? result.status),
          reason_message: result.reason_message || "O servidor rejeitou o parto; aguarde a conferência antes de reenviar.", created_at: new Date().toISOString() });
      }
      const audit = { ...effectiveResult, matched: true, recorded_at: new Date().toISOString() };
      const existingAudit = audits.findIndex(row => row.op_id === op.client_op_id);
      if (existingAudit < 0) audits.push(audit); else audits[existingAudit] = { ...audits[existingAudit], ...audit };
      terminal.push(op.client_op_id);
    }
    if (terminal.length) await upsertReconciliationObligations([{ fazendaId: gesture.fazenda_id, scope: "reproduction-v1", origins: [{ client_tx_id: gesture.client_tx_id, client_op_ids: terminal }] }]);
    if (terminal.length || retryScheduled) await db.queue_gestures.update(gesture.client_tx_id, { status: "PENDING", operation_results: audits });
  });
}

export async function reconcileReproductionForFarm(farm: string) {
  const key = `${farm}:reproduction-v1`;
  const captured = await db.transaction("r", [db.queue_ops, db.sync_reconcile_obligations], async () => {
    const all = await db.queue_ops.toArray();
    return { obligation: await db.sync_reconcile_obligations.get(key), all,
      ops: all.filter(op => op.table === "reproduction_v1" && op.record.fazenda_id === farm && op.sync_state === "RECONCILE") };
  });
  if (!captured.obligation || !captured.ops.length) throw new Error("REPRODUCTION_RECONCILIATION_PENDING");
  const snapshots = await Promise.all(captured.ops.map(async op => {
    const response = await supabase.rpc("reproduction_reconciliation_snapshot_v1", { p_farm: farm, p_event: op.record.event.id, p_animal: op.record.event.animal_id });
    if (response.error) throw response.error;
    return verifyReproductionSnapshot(farm, op, response.data);
  }));
  await db.transaction("rw", [db.queue_ops, db.queue_gestures, db.queue_rejections, db.sync_reconcile_obligations, db.event_eventos, db.event_eventos_reproducao, db.state_animais, db.state_agenda_itens, db.ops_sanitario_agenda_v2, db.ops_sanitario_agenda_animais_v2], async () => {
    const obligation = await db.sync_reconcile_obligations.get(key);
    if (obligation?.generation_id !== captured.obligation?.generation_id) throw new Error("REPRODUCTION_ACK_CHANGED");
    for (const [index, original] of captured.ops.entries()) {
      const op = await db.queue_ops.get(original.client_op_id), snapshot = snapshots[index];
      if (!op || op.sync_state !== "RECONCILE" || !sameLocalValue(op.record, original.record) ||
          !sameLocalValue(op.reproduction_result, original.reproduction_result) || !sameLocalValue(op.reproduction_local_agendas, original.reproduction_local_agendas) ||
          !sameLocalValue(op.reproduction_local_calves, original.reproduction_local_calves)) throw new Error("REPRODUCTION_ACK_CHANGED");
      const eventId = String(op.record.event.id);
      const localEvent = await db.event_eventos.get(eventId), localDetail = await db.event_eventos_reproducao.get(eventId);
      if ((localEvent && (localEvent.client_tx_id !== op.client_tx_id || localEvent.fazenda_id !== farm || !fieldsMatch(localEvent as unknown as Row, { ...op.record.event, client_tx_id: op.client_tx_id }, eventFields, true))) ||
          (localDetail && (localDetail.client_tx_id !== op.client_tx_id || localDetail.fazenda_id !== farm || !fieldsMatch(localDetail as unknown as Row, { ...op.record.detail, client_tx_id: op.client_tx_id }, detailFields, true)))) throw new Error("REPRODUCTION_LOCAL_FACT_CHANGED");
      if (snapshot.outcome === "APPLIED" && snapshot.event && snapshot.detail) {
        await db.event_eventos.put(snapshot.event as never);
        await db.event_eventos_reproducao.put(snapshot.detail as never);
        if (op.reproduction_result?.status !== "APPLIED") {
          const gesture = await db.queue_gestures.get(op.client_tx_id);
          const audits = gesture?.operation_results ?? [];
          const audit = { op_id: op.client_op_id, status: "APPLIED" as const, operation_identity: { fazenda_id: farm, event_id: eventId, client_op_id: op.client_op_id, client_tx_id: op.client_tx_id }, canonical_result: snapshot.receipt as NonNullable<SyncOperationResult["canonical_result"]>, matched: true, recorded_at: new Date().toISOString() };
          const at = audits.findIndex(row => row.op_id === op.client_op_id);
          if (at < 0) audits.push(audit); else audits[at] = audit;
          await db.queue_gestures.update(op.client_tx_id, { operation_results: audits });
        }
      } else {
        // A rejected birth is still a user-recorded fact. Keep its complete
        // local command and effects for explicit review instead of erasing it.
        if (op.record.detail?.tipo === "parto" && !op.record.event?.corrige_evento_id) {
          await db.queue_ops.update(op.client_op_id, { sync_state: "REJECTED", next_attempt_at: undefined });
          await db.queue_gestures.update(op.client_tx_id, { status: "REJECTED", sync_result: "REJECTED", completed_at: new Date().toISOString() });
          continue;
        }
        if (op.reproduction_local_calves?.length) throw new Error("REPRODUCTION_AUXILIARY_RECONCILIATION_REQUIRED");
        const companions = captured.all.filter(item => item.client_tx_id === op.client_tx_id && item.client_op_id !== op.client_op_id);
        if (op.reproduction_legacy && companions.length) throw new Error("REPRODUCTION_LEGACY_EFFECT_REVIEW_REQUIRED");
        const currentCompanions = (await db.queue_ops.where("client_tx_id").equals(op.client_tx_id).toArray()).filter(item => item.client_op_id !== op.client_op_id);
        companions.sort((a, b) => a.client_op_id.localeCompare(b.client_op_id));
        currentCompanions.sort((a, b) => a.client_op_id.localeCompare(b.client_op_id));
        if (!sameLocalValue(companions, currentCompanions)) throw new Error("REPRODUCTION_ACK_CHANGED");
        const birthAgendas = (await db.ops_sanitario_agenda_v2.toArray()).filter(row => row.fazenda_id === farm && row.metadata?.birth_event_id === eventId);
        const expectedAgendas = op.reproduction_local_agendas ?? [];
        if (birthAgendas.length !== expectedAgendas.length) throw new Error("REPRODUCTION_AUXILIARY_RECONCILIATION_REQUIRED");
        const effectIds = new Set<string>(expectedAgendas.flatMap(item => [item.agenda.id, item.animal.animal_id]));
        for (const companion of companions) if (companion.table === "animais" && companion.action === "INSERT" && typeof companion.record.id === "string") effectIds.add(companion.record.id);
        if ((await db.queue_ops.toArray()).some(other => other.client_tx_id !== op.client_tx_id && other.record?.fazenda_id === farm && referencesAny(other.record, effectIds)) ||
            (await db.event_eventos.toArray()).some(fact => fact.fazenda_id === farm && fact.id !== eventId && (effectIds.has(String(fact.animal_id)) || effectIds.has(String(fact.source_task_id)) || effectIds.has(String(fact.source_sanitario_agenda_v2_id))))) throw new Error("REPRODUCTION_AUXILIARY_RECONCILIATION_REQUIRED");
        const gesture = await db.queue_gestures.get(op.client_tx_id);
        for (const item of expectedAgendas) {
          const agenda = await db.ops_sanitario_agenda_v2.get(item.agenda.id);
          const participants = await db.ops_sanitario_agenda_animais_v2.where("agenda_id").equals(item.agenda.id).toArray();
          if (!sameLocalValue(agenda, item.agenda) || item.agenda.fazenda_id !== farm || item.agenda.client_tx_id !== op.client_tx_id ||
              item.agenda.metadata?.birth_event_id !== eventId || participants.length !== 1 || !sameLocalValue(participants[0], item.animal)) throw new Error("REPRODUCTION_AUXILIARY_RECONCILIATION_REQUIRED");
          if (item.queueOp) {
            const pendingAgenda = companions.find(candidate => candidate.client_op_id === item.queueOp?.client_op_id);
            if (!pendingAgenda || pendingAgenda.table !== "sanitario_v2" || !sameLocalValue(pendingAgenda.record, item.queueOp.record) ||
                (pendingAgenda.sync_state && pendingAgenda.sync_state !== "PENDING") || pendingAgenda.retry_count || pendingAgenda.sanitary_receipt ||
                gesture?.operation_results?.some(result => result.op_id === pendingAgenda.client_op_id)) throw new Error("REPRODUCTION_AUXILIARY_RECONCILIATION_REQUIRED");
          }
        }
        for (const item of expectedAgendas) {
          await db.ops_sanitario_agenda_animais_v2.delete([item.agenda.id, item.animal.animal_id]);
          await db.ops_sanitario_agenda_v2.delete(item.agenda.id);
        }
        for (const companion of [...companions].reverse()) {
          if (companion.table === "sanitario_v2" && expectedAgendas.some(item => item.queueOp?.client_op_id === companion.client_op_id)) {
            await db.queue_ops.delete(companion.client_op_id);
            continue;
          }
          if (!["animais", "agenda_itens"].includes(companion.table) || !["INSERT", "UPDATE"].includes(companion.action)) throw new Error("REPRODUCTION_AUXILIARY_RECONCILIATION_REQUIRED");
          const id = companion.record.id;
          if (typeof id !== "string") throw new Error("REPRODUCTION_LOCAL_EFFECT_CHANGED");
          const store = db.table(getLocalStoreName(companion.table));
          const current = await store.get(id) as Row | undefined;
          if (!current || current.fazenda_id !== farm || current.client_op_id !== companion.client_op_id || current.client_tx_id !== op.client_tx_id) throw new Error("REPRODUCTION_LOCAL_EFFECT_CHANGED");
          const before = asRow(companion.before_snapshot);
          const expected = companion.action === "INSERT" ? companion.record : before && { ...before, ...companion.record };
          if (!expected || !sameLocalValue(current, expected)) throw new Error("REPRODUCTION_LOCAL_EFFECT_CHANGED");
          if (companion.action === "INSERT") await store.delete(id);
          else {
            await store.put(companion.before_snapshot);
          }
          await db.queue_ops.delete(companion.client_op_id);
        }
        if (localEvent) await db.event_eventos.delete(eventId);
        if (localDetail) await db.event_eventos_reproducao.delete(eventId);
        await db.queue_rejections.add({ client_tx_id: op.client_tx_id, client_op_id: op.client_op_id, fazenda_id: farm,
          table: op.table, action: "INSERT", reason_code: String(op.reproduction_result?.reason_code ?? snapshot.outcome),
          reason_message: "Fato reprodutivo rejeitado; revise antes de enviar uma nova intenção.", created_at: new Date().toISOString() });
      }
      await db.queue_ops.delete(op.client_op_id);
      if (!(await db.queue_ops.where("client_tx_id").equals(op.client_tx_id).count())) {
        const rejected = snapshot.outcome !== "APPLIED";
        await db.queue_gestures.update(op.client_tx_id, { status: rejected ? "REJECTED" : "DONE", sync_result: rejected ? "REJECTED" : "APPLIED", completed_at: new Date().toISOString() });
      }
    }
    if (!(await db.queue_ops.toArray()).some(op => op.table === "reproduction_v1" && op.record.fazenda_id === farm && op.sync_state === "RECONCILE")) await db.sync_reconcile_obligations.delete(key);
  });
}
