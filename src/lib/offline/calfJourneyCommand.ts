import type { Operation } from "./types";

export const isCalfJourneyCommandOperation = (op: Operation) => op.table === "calf_journey_v1";

export function buildCalfInitialWeightCommandOperation(ops: readonly Operation[], farm: string): Operation {
  const events = ops.filter(op => op.table === "eventos" && op.action === "INSERT");
  const details = ops.filter(op => op.table === "eventos_pesagem" && op.action === "INSERT");
  if (ops.length !== 2 || events.length !== 1 || details.length !== 1) throw new Error("CALF_INITIAL_WEIGHT_EFFECT_SET_INVALID");
  const [event] = events, [detail] = details;
  if (!event.record?.id || !event.record?.animal_id || event.record.dominio !== "pesagem" || event.record.source_task_id != null ||
      !["neonatal", "desenvolvimento"].includes(event.record.payload?.fase) ||
      (event.record.payload?.fase === "desenvolvimento" && !["pesagem_d90", "pesagem_pre_desmame"].includes(event.record.payload?.milestone_key)) ||
      typeof event.record.payload?.birth_event_id !== "string" ||
      typeof event.record.payload?.mother_id !== "string" || detail.record?.evento_id !== event.record.id ||
      ops.some(op => op.record?.fazenda_id !== farm || op.client_tx_id !== event.client_tx_id ||
        op.record?.client_tx_id !== op.client_tx_id || op.record?.client_op_id !== op.client_op_id))
    throw new Error("CALF_INITIAL_WEIGHT_EFFECT_IDENTITY_INVALID");
  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
  return { table: "calf_journey_v1", action: "INSERT", client_op_id: event.client_op_id, client_tx_id: event.client_tx_id,
    created_at: event.created_at, sync_state: "PENDING", calf_journey_local_ops: copy(ops),
    record: { domain: "calf_journey_v1", command: "apply_calf_initial_weight", contract_version: 1,
      fazenda_id: farm, client_tx_id: event.client_tx_id, client_op_id: event.client_op_id,
      event: copy(event.record), detail: copy(detail.record) } };
}

/** Build only from a complete, already materialized gesture; never invent identities. */
export function buildCalfJourneyCommandOperation(ops: readonly Operation[], farm: string): Operation {
  const events = ops.filter(op => op.table === "eventos" && op.action === "INSERT");
  const details = ops.filter(op => ["eventos_pesagem", "eventos_nutricao"].includes(op.table) && op.action === "INSERT");
  const agendas = ops.filter(op => op.table === "agenda_itens" && op.action === "UPDATE");
  const animals = ops.filter(op => op.table === "animais" && op.action === "UPDATE");
  const movements = ops.filter(op => op.table === "movement_v1" && op.action === "INSERT");
  if (events.length !== 1 || details.length !== 1 || agendas.length !== 1 || animals.length > 1 || movements.length > 1 ||
      events.length + details.length + agendas.length + animals.length + movements.length !== ops.length)
    throw new Error("CALF_JOURNEY_EFFECT_SET_INVALID");
  const [event] = events, [detail] = details, [agenda] = agendas, movement = movements[0], animal = animals[0];
  const key = event.record?.payload?.milestone_key;
  if (!event.record?.id || !event.record?.animal_id || !agenda.record?.id ||
      event.record.source_task_id !== agenda.record.id || detail.record?.evento_id !== event.record.id ||
      agenda.record.source_evento_id !== event.record.id || agenda.record.status !== "concluido" || !agenda.before_snapshot ||
      event.record.payload?.journey !== "cria" || !["pesagem_d7", "pesagem_d30", "desmame"].includes(key) ||
      (key === "desmame" ? detail.table !== "eventos_nutricao" || !animal || animal.record.id !== event.record.animal_id || !animal.before_snapshot
        : detail.table !== "eventos_pesagem" || !!animal || !!movement) ||
      (movement && (movement.record?.subject_id !== event.record.animal_id || movement.record?.payload?.weaning_event_id !== event.record.id)) ||
      ops.some(op => op.record?.fazenda_id !== farm || op.client_tx_id !== event.client_tx_id ||
        op.record?.client_tx_id !== op.client_tx_id || op.record?.client_op_id !== op.client_op_id))
    throw new Error("CALF_JOURNEY_EFFECT_IDENTITY_INVALID");
  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
  return {
    table: "calf_journey_v1", action: "INSERT", client_op_id: event.client_op_id, client_tx_id: event.client_tx_id,
    created_at: event.created_at, sync_state: "PENDING", calf_journey_local_ops: copy(ops),
    record: { domain: "calf_journey_v1", command: "apply_calf_journey", contract_version: 1,
      fazenda_id: farm, client_tx_id: event.client_tx_id, client_op_id: event.client_op_id, agenda_id: agenda.record.id,
      event: copy(event.record), detail: copy(detail.record), ...(movement ? { movement: copy(movement.record) } : {}) },
  };
}
