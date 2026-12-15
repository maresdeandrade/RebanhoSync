import { describe, expect, it } from "vitest";
import { buildCalfInitialWeightCommandOperation, buildCalfJourneyCommandOperation } from "../calfJourneyCommand";
import type { Operation } from "../types";

const farm = "farm", tx = "tx", event = "event", calf = "calf", agenda = "agenda";
const op = (table: string, id: string, record: Record<string, unknown>, extra: Partial<Operation> = {}): Operation => ({
  table, action: table === "agenda_itens" || table === "animais" ? "UPDATE" : "INSERT",
  client_op_id: id, client_tx_id: tx, created_at: "2026-12-01T12:00:00Z", sync_state: "PENDING",
  record: { ...record, fazenda_id: farm, client_tx_id: tx, client_op_id: id, client_id: "client", client_recorded_at: "2026-12-01T12:00:00Z" }, ...extra,
});
const weightOps = () => [
  op("eventos", "event-op", { id: event, animal_id: calf, dominio: "pesagem", source_task_id: agenda,
    occurred_at: "2026-05-08T15:00:00Z", payload: { journey: "cria", milestone_key: "pesagem_d7" } }),
  op("eventos_pesagem", "detail-op", { evento_id: event, peso_kg: 38 }),
  op("agenda_itens", "agenda-op", { id: agenda, status: "concluido", source_evento_id: event }, { before_snapshot: { id: agenda, fazenda_id: farm, status: "agendado" } }),
];

describe("calf journey atomic envelope", () => {
  it("retains event and detail identities and snapshots in a single command", () => {
    const ops = weightOps();
    const result = buildCalfJourneyCommandOperation(ops, farm);
    expect(result).toMatchObject({ table: "calf_journey_v1", client_op_id: "event-op", client_tx_id: tx,
      record: { domain: "calf_journey_v1", command: "apply_calf_journey", fazenda_id: farm, agenda_id: agenda,
        event: ops[0].record, detail: ops[1].record }, calf_journey_local_ops: ops });
  });
  it("rejects mixed farms, mismatched details, and unrelated operations", () => {
    for (const ops of [
      [weightOps()[0], { ...weightOps()[1], record: { ...weightOps()[1].record, fazenda_id: "other" } }, weightOps()[2]],
      [weightOps()[0], { ...weightOps()[1], record: { ...weightOps()[1].record, evento_id: "other" } }, weightOps()[2]],
      [...weightOps(), op("lotes", "other", { id: "lot" })],
    ]) expect(() => buildCalfJourneyCommandOperation(ops, farm)).toThrow();
  });
  it("embeds the existing movement command and its snapshot with the weaning fact", () => {
    const eventOp = op("eventos", "event-op", { id: event, animal_id: calf, dominio: "nutricao", source_task_id: agenda,
      occurred_at: "2026-11-27T15:00:00Z", payload: { journey: "cria", milestone_key: "desmame", procedimento: "desmame" } });
    const detail = op("eventos_nutricao", "detail-op", { evento_id: event, quantidade_kg: null });
    const animal = op("animais", "animal-op", { id: calf, payload: { weaning: { event_id: event } } }, { before_snapshot: { id: calf, fazenda_id: farm } });
    const movement = op("movement_v1", "movement-op", { subject_id: calf, event_id: "movement", payload: { weaning_event_id: event } }, { before_snapshot: { id: calf, fazenda_id: farm } });
    const operations = [eventOp, detail, animal, weightOps()[2], movement];
    const result = buildCalfJourneyCommandOperation(operations, farm);
    expect(result.record.movement).toEqual(movement.record);
    expect(result.calf_journey_local_ops).toEqual(operations);
  });
  it("groups one neonatal weight without inventing an agenda or changing its identifiers", () => {
    const initial = op("eventos", "event-op", { id: event, animal_id: calf, dominio: "pesagem", source_task_id: null,
      occurred_at: "2026-05-02T15:00:00Z", payload: { fase: "neonatal", birth_event_id: "birth", mother_id: "mother" } });
    const detail = op("eventos_pesagem", "detail-op", { evento_id: event, peso_kg: 33 });
    const command = buildCalfInitialWeightCommandOperation([initial, detail], farm);
    expect(command).toMatchObject({ table: "calf_journey_v1", client_op_id: "event-op", record: {
      command: "apply_calf_initial_weight", event: initial.record, detail: detail.record }, calf_journey_local_ops: [initial, detail] });
    expect(command.record.agenda_id).toBeUndefined();
    expect(() => buildCalfInitialWeightCommandOperation([initial, { ...detail, record: { ...detail.record, evento_id: "other" } }], farm)).toThrow();
  });
});
