import { supabase } from "@/lib/supabase";
import { getActiveFarmId } from "@/lib/storage";
import { assertValidAnimalTaxonomyFactsContract, readTaxonomyFactsRecord } from "@/lib/animals/taxonomyFactsContract";
import { buildAnimalTaxonomyFactsPayload } from "@/lib/animals/taxonomy";
import { rebuildReproductiveProjection, reproductiveTaxonomyPatch, type ReproductiveProjectionEvent } from "@/lib/reproduction/status";
import { db, LOCAL_OWNERSHIP_KEY } from "./db";
import { revalidateRecoveredFarmForSync } from "./farmAccess";
import { canonicalMovementJson } from "./movementDigest";
import { requireLocalOwnership } from "./ownership";
import { matchesReproductionFacts } from "./reproductionReconciliation";
import type { Operation, Rejection } from "./types";

type Row = Record<string, unknown>;
const row = (value: unknown): Row | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : null;
const equal = (a: unknown, b: unknown): boolean => a === undefined || b === undefined
  ? a === b : canonicalMovementJson(JSON.parse(JSON.stringify(a))) === canonicalMovementJson(JSON.parse(JSON.stringify(b)));

function mergeValue(base: unknown, intended: unknown, remote: unknown): unknown {
  if (equal(intended, base)) return remote;
  if (equal(remote, base) || equal(intended, remote)) return intended;
  const original = row(base), local = row(intended), server = row(remote);
  if (local && server && (original || base === undefined)) {
    const before = original ?? {};
    const keys = new Set([...Object.keys(before), ...Object.keys(local), ...Object.keys(server)]);
    return Object.fromEntries([...keys].flatMap(key => {
      const value = mergeValue(before[key], local[key], server[key]);
      return value === undefined ? [] : [[key, value]];
    }));
  }
  throw new Error("REPRODUCTION_PROJECTION_FIELD_CONFLICT");
}

async function readCurrentReproductiveHistory(farm: string, animal: string, birthId: string) {
  const events: Row[] = [];
  for (let offset = 0;; offset += 100) {
    const result = await supabase.from("eventos").select("*").eq("fazenda_id", farm).eq("animal_id", animal)
      .eq("dominio", "reproducao").is("deleted_at", null).order("id").range(offset, offset + 99);
    if (result.error || !Array.isArray(result.data)) throw new Error("REPRODUCTION_PROJECTION_HISTORY_UNAVAILABLE");
    events.push(...result.data as Row[]);
    if (result.data.length < 100) break;
  }
  const ids = events.map(event => event.id);
  if (!ids.includes(birthId) || ids.some(id => typeof id !== "string") || new Set(ids).size !== ids.length ||
      events.some(event => event.fazenda_id !== farm || event.animal_id !== animal || event.dominio !== "reproducao" || event.deleted_at != null))
    throw new Error("REPRODUCTION_PROJECTION_HISTORY_UNAVAILABLE");
  const details: Row[] = [];
  for (let offset = 0; offset < ids.length; offset += 100) {
    const result = await supabase.from("eventos_reproducao").select("*").eq("fazenda_id", farm).is("deleted_at", null).in("evento_id", ids.slice(offset, offset + 100));
    if (result.error || !Array.isArray(result.data)) throw new Error("REPRODUCTION_PROJECTION_HISTORY_UNAVAILABLE");
    details.push(...result.data as Row[]);
  }
  const byId = new Map(details.map(detail => [detail.evento_id, detail]));
  if (details.length !== ids.length || byId.size !== ids.length || details.some(detail => detail.fazenda_id !== farm || detail.deleted_at != null || !ids.includes(detail.evento_id) || !["IA", "cobertura", "diagnostico", "parto", "aborto"].includes(String(detail.tipo))))
    throw new Error("REPRODUCTION_PROJECTION_HISTORY_UNAVAILABLE");
  const projection = rebuildReproductiveProjection(events.map(event => ({ ...event, details: byId.get(event.id) })) as unknown as ReproductiveProjectionEvent[]);
  if (projection.inconsistency || !projection.lastBirthDate) throw new Error("REPRODUCTION_PROJECTION_HISTORY_INVALID");
  return { ids: (ids as string[]).sort(), projection };
}

function otherPendingHistory(ops: Operation[], farm: string, animal: string, birthTx: string) {
  return ops.some(item => item.client_tx_id !== birthTx && item.record.fazenda_id === farm &&
    ((item.table === "reproduction_v1" && row(item.record.event)?.animal_id === animal) ||
     (item.table === "eventos" && item.record.animal_id === animal && item.record.dominio === "reproducao")));
}

/** Re-arm only a provably uncommitted projection, retaining later local edits. */
export async function rebaseRejectedBirthProjection(rejection: Rejection) {
  const op = await db.queue_ops.get(rejection.client_op_id);
  const gesture = await db.queue_gestures.get(rejection.client_tx_id);
  if (!op || !gesture || op.table !== "animais" || op.action !== "UPDATE" || !op.reproduction_projection_event_id ||
      op.client_tx_id !== rejection.client_tx_id || op.record.fazenda_id !== rejection.fazenda_id || gesture.fazenda_id !== rejection.fazenda_id ||
      op.sync_state !== "REJECTED" || !["STATE_REVISION_CONFLICT", "REPRODUCTION_PROJECTION_STALE"].includes(op.blocked_reason ?? "") || getActiveFarmId() !== rejection.fazenda_id)
    throw new Error("REPRODUCTION_PROJECTION_CONTEXT_CHANGED");
  const expected = op.expected_revision;
  const before = row(op.before_snapshot), intended = row(op.record.payload);
  if (!Number.isSafeInteger(expected) || Number(expected) < 1 || !before || before.id !== op.record.id || before.fazenda_id !== rejection.fazenda_id || before.revision !== expected || !row(before.payload) || !intended)
    throw new Error("REPRODUCTION_PROJECTION_BASELINE_INVALID");
  const audit = gesture.operation_results?.find(item => item.status === "APPLIED" && item.matched && item.operation_identity?.event_id === op.reproduction_projection_event_id && item.operation_identity?.fazenda_id === rejection.fazenda_id && item.operation_identity?.client_tx_id === rejection.client_tx_id);
  if (!audit || !audit.operation_identity || audit.canonical_result?.status !== "APPLIED" || Object.entries(audit.operation_identity).some(([key, value]) => audit.canonical_result?.[key] !== value))
    throw new Error("REPRODUCTION_PROJECTION_BIRTH_UNVERIFIED");

  const sessionResult = await supabase.auth.getSession();
  const session = sessionResult.data.session;
  if (sessionResult.error || !session?.user?.id) throw new Error("REPRODUCTION_PROJECTION_AUTH_REQUIRED");
  await requireLocalOwnership(session.user.id);
  await revalidateRecoveredFarmForSync(session, rejection.fazenda_id);
  const userResult = await supabase.auth.getUser();
  if (userResult.error || userResult.data.user?.id !== session.user.id) throw new Error("REPRODUCTION_PROJECTION_AUTH_REQUIRED");
  const [remoteResult, snapshotResult, localEvent, localDetail] = await Promise.all([
    supabase.from("animais").select("*").eq("fazenda_id", rejection.fazenda_id).eq("id", String(op.record.id)).maybeSingle(),
    supabase.rpc("reproduction_reconciliation_snapshot_v1", { p_farm: rejection.fazenda_id, p_event: op.reproduction_projection_event_id, p_animal: op.record.id }),
    db.event_eventos.get(op.reproduction_projection_event_id), db.event_eventos_reproducao.get(op.reproduction_projection_event_id),
  ]);
  const remote = row(remoteResult.data), snapshot = row(snapshotResult.data), mother = row(snapshot?.animal), ledger = row(snapshot?.recibo), receipt = row(ledger?.receipt), command = row(ledger?.command);
  if (snapshotResult.error || !snapshot || snapshot.fazenda_id !== rejection.fazenda_id || !receipt || receipt.status !== "APPLIED" ||
      Object.entries(audit.operation_identity).some(([key, value]) => receipt[key] !== value) || !command ||
      command.fazenda_id !== rejection.fazenda_id || command.client_tx_id !== rejection.client_tx_id || command.client_op_id !== audit.operation_identity.client_op_id ||
      !mother || mother.id !== op.record.id || mother.fazenda_id !== rejection.fazenda_id || !localEvent || localEvent.animal_id !== op.record.id || localEvent.client_op_id !== audit.operation_identity.client_op_id || !localDetail || localDetail.tipo !== "parto" || !matchesReproductionFacts(rejection.fazenda_id, localEvent as unknown as Row, localDetail as unknown as Row, snapshot.evento, snapshot.detalhe) ||
      !matchesReproductionFacts(rejection.fazenda_id, localEvent as unknown as Row, localDetail as unknown as Row, command.event, command.detail))
    throw new Error("REPRODUCTION_PROJECTION_BIRTH_UNVERIFIED");
  if (remoteResult.error || !remote || remote.id !== op.record.id || remote.fazenda_id !== rejection.fazenda_id || remote.deleted_at != null || remote.status !== "ativo" || !Number.isSafeInteger(remote.revision) || !row(remote.payload))
    throw new Error("REPRODUCTION_PROJECTION_REMOTE_UNAVAILABLE");
  const replay = remote.client_op_id === op.client_op_id && remote.client_tx_id === op.client_tx_id;
  const { __reproduction_history_ids: _historyGuard, ...intendedFacts } = intended;
  if (replay && !equal(remote.payload, intendedFacts)) throw new Error("REPRODUCTION_PROJECTION_COMMIT_UNKNOWN");
  const stale = op.blocked_reason === "REPRODUCTION_PROJECTION_STALE";
  if (!replay && remote.revision !== Number(expected) + 1 && !(stale && remote.revision === expected)) throw new Error("REPRODUCTION_PROJECTION_COMMIT_UNKNOWN");
  let payload: Row;
  if (replay) payload = intended;
  else if (stale) {
    if (otherPendingHistory(await db.queue_ops.toArray(), rejection.fazenda_id, String(op.record.id), op.client_tx_id)) throw new Error("REPRODUCTION_PROJECTION_PENDING_HISTORY");
    const history = await readCurrentReproductiveHistory(rejection.fazenda_id, String(op.record.id), op.reproduction_projection_event_id);
    const baseFacts = row(row(before.payload)?.taxonomy_facts) ?? {};
    const intendedTaxonomy = { ...(row(intendedFacts.taxonomy_facts) ?? {}) };
    for (const key of ["prenhez_confirmada", "data_prevista_parto", "data_ultimo_parto"]) {
      if (key in baseFacts) intendedTaxonomy[key] = baseFacts[key]; else delete intendedTaxonomy[key];
    }
    const independent = mergeValue(before.payload, { ...intendedFacts, taxonomy_facts: intendedTaxonomy }, remote.payload) as Row;
    payload = { ...buildAnimalTaxonomyFactsPayload(independent, reproductiveTaxonomyPatch(history.projection), "reproduction_event"), __reproduction_history_ids: history.ids };
  } else payload = mergeValue(before.payload, intended, remote.payload) as Row;
  const taxonomy = readTaxonomyFactsRecord(payload);
  if (taxonomy) assertValidAnimalTaxonomyFactsContract(taxonomy);
  const latest = await supabase.auth.getSession();
  if (latest.error || latest.data.session?.user.id !== session.user.id || getActiveFarmId() !== rejection.fazenda_id)
    throw new Error("REPRODUCTION_PROJECTION_CONTEXT_CHANGED");

  return db.transaction("rw", [db.queue_ops, db.queue_gestures, db.local_ownership, db.event_eventos, db.event_eventos_reproducao], async () => {
    const [current, currentGesture, ownership, event, detail] = await Promise.all([
      db.queue_ops.get(op.client_op_id), db.queue_gestures.get(op.client_tx_id), db.local_ownership.get(LOCAL_OWNERSHIP_KEY),
      db.event_eventos.get(op.reproduction_projection_event_id!), db.event_eventos_reproducao.get(op.reproduction_projection_event_id!),
    ]);
    if (!current || !currentGesture || current.sync_state !== "REJECTED" || current.blocked_reason !== op.blocked_reason ||
        current.expected_revision !== expected || !equal(current.record, op.record) || !equal(current.before_snapshot, op.before_snapshot) ||
        !equal(currentGesture.operation_results, gesture.operation_results) || !equal(event, localEvent) || !equal(detail, localDetail) ||
        ownership?.owner_user_id !== session.user.id || getActiveFarmId() !== rejection.fazenda_id ||
        (stale && otherPendingHistory(await db.queue_ops.toArray(), rejection.fazenda_id, String(op.record.id), op.client_tx_id)))
      throw new Error("REPRODUCTION_PROJECTION_CONTEXT_CHANGED");
    await db.queue_ops.update(op.client_op_id, {
      sync_state: "PENDING", blocked_reason: undefined, next_attempt_at: undefined, retry_count: (current.retry_count ?? 0) + 1,
      ...(replay ? {} : { expected_revision: Number(remote.revision), before_snapshot: remote, record: { ...current.record, payload, updated_at: new Date().toISOString() } }),
    });
    await db.queue_gestures.update(op.client_tx_id, { status: "PENDING", sync_result: undefined, completed_at: undefined, retry_count: (currentGesture.retry_count ?? 0) + 1, last_error: "Projeção do parto revalidada para reenvio" });
    return { clientTxId: op.client_tx_id, clientOpId: op.client_op_id };
  });
}
