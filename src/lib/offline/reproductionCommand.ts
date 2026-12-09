import type { Operation } from "./types";
import { db } from "./db";

export const isReproductionCommandOperation = (op: Operation) => op.table === "reproduction_v1";

/** Auxiliary operations must not cross the boundary before the fact converges. */
export function selectReproductionReadyOps(queued: readonly Operation[], ready: Operation[]): Operation[] {
  return queued.some(isReproductionCommandOperation) ? ready.filter(isReproductionCommandOperation) : ready;
}

/** An absent predecessor is safe only with its authenticated, matched receipt. */
export async function assessReproductionPredecessors(op: Operation): Promise<"READY" | "WAIT" | "BLOCKED"> {
  return db.transaction("r", [db.queue_ops, db.queue_gestures, db.event_eventos], async () => {
    for (const predecessor of op.reproduction_predecessors ?? []) {
      const pending = await db.queue_ops.get(predecessor.client_op_id);
      if (pending) {
        const legacyEvent = pending.table === "eventos_reproducao" ? await db.event_eventos.get(predecessor.event_id) : undefined;
        const fact = pending.table === "reproduction_v1" ? pending.record?.event : pending.table === "eventos" ? pending.record : legacyEvent;
        if (!["reproduction_v1", "eventos", "eventos_reproducao"].includes(pending.table) || pending.client_tx_id !== predecessor.client_tx_id || pending.record?.fazenda_id !== op.record.fazenda_id || fact?.id !== predecessor.event_id || fact?.animal_id !== op.record.event?.animal_id || fact?.fazenda_id !== op.record.fazenda_id || fact?.client_tx_id !== predecessor.client_tx_id || pending.sync_state === "REJECTED") return "BLOCKED";
        return "WAIT";
      }
      const gesture = await db.queue_gestures.get(predecessor.client_tx_id);
      const result = gesture?.operation_results?.find(row => row.op_id === predecessor.client_op_id);
      const expected = { fazenda_id: op.record.fazenda_id, event_id: predecessor.event_id, client_tx_id: predecessor.client_tx_id, client_op_id: predecessor.client_op_id };
      if (gesture?.fazenda_id !== op.record.fazenda_id || !result || !result.matched || result.status !== "APPLIED" ||
          Object.entries(expected).some(([key, value]) => result.operation_identity?.[key as keyof typeof result.operation_identity] !== value) ||
          (!result.reproduction_legacy_confirmed && (result.canonical_result?.status !== "APPLIED" || Object.entries(expected).some(([key, value]) => result.canonical_result?.[key] !== value)))) return "BLOCKED";
    }
    return "READY";
  });
}

/** Combines the factual event and detail using their already-persisted identities. */
export function buildReproductionCommandOperation(ops: readonly Operation[], farm: string): Operation {
  const events = ops.filter(op => op.table === "eventos" && op.action === "INSERT" && op.record?.dominio === "reproducao");
  const details = ops.filter(op => op.table === "eventos_reproducao" && op.action === "INSERT");
  if (events.length !== 1 || details.length !== 1) throw new Error("REPRODUCTION_PAIR_INVALID");
  const event = events[0], detail = details[0];
  if (event.record.fazenda_id !== farm || detail.record.fazenda_id !== farm ||
      typeof event.record.id !== "string" || detail.record.evento_id !== event.record.id ||
      event.client_tx_id !== detail.client_tx_id || event.record.client_tx_id !== event.client_tx_id ||
      detail.record.client_tx_id !== event.client_tx_id || event.record.client_op_id !== event.client_op_id ||
      detail.record.client_op_id !== detail.client_op_id || event.client_op_id === detail.client_op_id) {
    throw new Error("REPRODUCTION_PAIR_INVALID");
  }
  // Store precisely the JSON that will cross the network, including omission
  // of undefined optional fields, so receipt comparison survives a restart.
  const eventRecord = JSON.parse(JSON.stringify(event.record));
  const detailRecord = JSON.parse(JSON.stringify(detail.record));
  return {
    table: "reproduction_v1", action: "INSERT", client_op_id: event.client_op_id,
    client_tx_id: event.client_tx_id, created_at: event.created_at, sync_state: "PENDING",
    record: { domain: "reproduction_v1", command: "apply_reproduction", contract_version: 1,
      fazenda_id: farm, client_op_id: event.client_op_id, client_tx_id: event.client_tx_id,
      event: eventRecord, detail: detailRecord },
  };
}
