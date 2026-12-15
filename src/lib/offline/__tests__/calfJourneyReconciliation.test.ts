/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const remote = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase", () => ({ supabase: { rpc: remote.rpc } }));
import { db } from "../db";
import { buildCalfInitialWeightCommandOperation, buildCalfJourneyCommandOperation } from "../calfJourneyCommand";
import { recordCalfJourneyResults, reconcileCalfJourneyForFarm } from "../calfJourneyReconciliation";
import type { Gesture, Operation, SyncOperationResult } from "../types";

const farm = "farm", tx = "tx", eventId = "event", animalId = "calf", agendaId = "agenda";
const recorded = "2026-12-01T12:00:00.000Z";
const event = { id: eventId, fazenda_id: farm, dominio: "pesagem", animal_id: animalId, source_task_id: agendaId,
  occurred_at: "2026-05-08T15:00:00.000Z", payload: { journey: "cria", milestone_key: "pesagem_d7" },
  client_id: "test", client_op_id: "event-op", client_tx_id: tx, client_recorded_at: recorded };
const detail = { evento_id: eventId, fazenda_id: farm, peso_kg: 38, payload: {}, client_id: "test", client_op_id: "detail-op", client_tx_id: tx, client_recorded_at: recorded };
const animal = { id: animalId, fazenda_id: farm, lote_id: null, payload: {} };
const agendaBefore = { id: agendaId, fazenda_id: farm, animal_id: animalId, status: "agendado", source_evento_id: null };
const agendaAfter = { ...agendaBefore, status: "concluido", source_evento_id: eventId, client_id: "test", client_op_id: "agenda-op", client_tx_id: tx, client_recorded_at: recorded };
const base = (table: string, id: string, record: object, extra: Partial<Operation> = {}): Operation => ({ table,
  action: table === "agenda_itens" ? "UPDATE" : "INSERT", client_op_id: id, client_tx_id: tx, created_at: recorded, record, ...extra });
let command: Operation, gesture: Gesture;

beforeEach(async () => {
  vi.stubGlobal("crypto", webcrypto);
  vi.clearAllMocks();
  await db.open();
  for (const table of db.tables) await table.clear();
  command = buildCalfJourneyCommandOperation([
    base("eventos", "event-op", event), base("eventos_pesagem", "detail-op", detail),
    base("agenda_itens", "agenda-op", agendaAfter, { before_snapshot: agendaBefore }),
  ], farm);
  command.calf_journey_local_snapshot = { event, detail, animal, agenda: agendaAfter, movement_event: null, movement_detail: null };
  gesture = { client_tx_id: tx, fazenda_id: farm, client_id: "test", status: "SYNCING", created_at: recorded };
  await db.queue_gestures.put(gesture);
  await db.queue_ops.put(command);
  await db.event_eventos.put(event as never);
  await db.event_eventos_pesagem.put(detail as never);
  await db.state_animais.put(animal as never);
  await db.state_agenda_itens.put(agendaAfter as never);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function response(status: "APPLIED" | "CONFLICT"): SyncOperationResult {
  const identity = { fazenda_id: farm, event_id: eventId, client_op_id: "event-op", client_tx_id: tx };
  return { op_id: "event-op", status, operation_identity: identity,
    canonical_result: status === "APPLIED" ? { status, ...identity } : { status, reason_code: "STALE" } };
}
function snapshot() {
  const { domain: _domain, command: _command, ...input } = command.record;
  return { fazenda_id: farm, event, weight: detail, nutrition: null, animal, agenda: agendaAfter,
    movement_event: null, movement_detail: null, receipt: { command: input, receipt: response("APPLIED").canonical_result } };
}

describe("calf journey reconciliation", () => {
  it("persists the receipt and obligation before replacing local rows with verified server facts", async () => {
    await recordCalfJourneyResults(gesture, [command], [response("APPLIED")]);
    expect((await db.queue_ops.get("event-op"))?.sync_state).toBe("RECONCILE");
    expect(await db.sync_reconcile_obligations.get(`${farm}:calf-journey-v1`)).toBeDefined();
    remote.rpc.mockResolvedValue({ data: snapshot(), error: null });
    await reconcileCalfJourneyForFarm(farm);
    expect(await db.queue_ops.count()).toBe(0);
    expect(await db.sync_reconcile_obligations.count()).toBe(0);
    expect((await db.queue_gestures.get(tx))?.status).toBe("DONE");
    expect(await db.event_eventos.get(eventId)).toMatchObject({ id: eventId, fazenda_id: farm });
  });
  it("never erases a later local edit after a remote conflict", async () => {
    await recordCalfJourneyResults(gesture, [command], [response("CONFLICT")]);
    await db.state_agenda_itens.update(agendaId, { payload: { note: "later edit" } });
    remote.rpc.mockResolvedValue({ data: { ...snapshot(), receipt: null, event: null, weight: null, agenda: agendaBefore }, error: null });
    await expect(reconcileCalfJourneyForFarm(farm)).rejects.toThrow();
    expect(await db.state_agenda_itens.get(agendaId)).toMatchObject({ payload: { note: "later edit" } });
    expect(await db.event_eventos.get(eventId)).toBeDefined();
    expect(await db.queue_ops.get("event-op")).toBeDefined();
    expect(await db.sync_reconcile_obligations.get(`${farm}:calf-journey-v1`)).toBeDefined();
  });
  it("restores authoritative state after a rejected command only while local effects are unchanged", async () => {
    await recordCalfJourneyResults(gesture, [command], [response("CONFLICT")]);
    remote.rpc.mockResolvedValue({ data: { ...snapshot(), receipt: null, event: null, weight: null, agenda: agendaBefore }, error: null });
    await reconcileCalfJourneyForFarm(farm);
    expect(await db.event_eventos.get(eventId)).toBeUndefined();
    expect(await db.event_eventos_pesagem.get(eventId)).toBeUndefined();
    expect(await db.state_agenda_itens.get(agendaId)).toMatchObject({ status: "agendado" });
    expect(await db.queue_ops.get("event-op")).toMatchObject({ sync_state: "REJECTED" });
    expect(await db.queue_rejections.count()).toBe(1);
    expect((await db.queue_gestures.get(tx))?.status).toBe("REJECTED");
  });
  it("preserves the command when the authenticated snapshot diverges from the receipt", async () => {
    await recordCalfJourneyResults(gesture, [command], [response("APPLIED")]);
    remote.rpc.mockResolvedValue({ data: { ...snapshot(), weight: { ...detail, peso_kg: 39 } }, error: null });
    await expect(reconcileCalfJourneyForFarm(farm)).rejects.toThrow("CALF_JOURNEY_RECEIPT_UNOBSERVED");
    expect(await db.queue_ops.get("event-op")).toBeDefined();
    expect(await db.sync_reconcile_obligations.get(`${farm}:calf-journey-v1`)).toBeDefined();
  });
  it("lets a matching committed receipt override an earlier conflict response", async () => {
    await recordCalfJourneyResults(gesture, [command], [response("CONFLICT")]);
    remote.rpc.mockResolvedValue({ data: snapshot(), error: null });
    await reconcileCalfJourneyForFarm(farm);
    expect((await db.queue_gestures.get(tx))?.operation_results?.[0]).toMatchObject({ status: "APPLIED", matched: true });
    expect((await db.queue_gestures.get(tx))?.status).toBe("DONE");
  });
  it("reconciles the first weight and neonatal projection without an agenda", async () => {
    const initialEvent = { ...event, source_task_id: null, payload: { fase: "neonatal", birth_event_id: "birth", mother_id: "mother" } };
    const initialDetail = { ...detail, peso_kg: 33 };
    const initialAnimal = { ...animal, payload: { neonatal_setup: { initial_weight_kg: 33, initial_weight_event_id: eventId, initial_weight_recorded_at: recorded } } };
    command = buildCalfInitialWeightCommandOperation([base("eventos", "event-op", initialEvent), base("eventos_pesagem", "detail-op", initialDetail)], farm);
    command.calf_journey_local_snapshot = { event: initialEvent, detail: initialDetail, animal: initialAnimal, agenda: null, movement_event: null, movement_detail: null };
    await db.queue_ops.put(command); await db.event_eventos.put(initialEvent as never); await db.event_eventos_pesagem.put(initialDetail as never); await db.state_animais.put(initialAnimal as never);
    await recordCalfJourneyResults(gesture, [command], [response("APPLIED")]);
    const { domain: _domain, command: _command, ...input } = command.record;
    remote.rpc.mockResolvedValue({ data: { fazenda_id: farm, event: initialEvent, weight: initialDetail, nutrition: null, animal: initialAnimal, agenda: null,
      movement_event: null, movement_detail: null, receipt: { command: input, receipt: response("APPLIED").canonical_result } }, error: null });
    await reconcileCalfJourneyForFarm(farm);
    expect(remote.rpc).toHaveBeenCalledWith("calf_journey_snapshot_v1", expect.objectContaining({ p_agenda: null }));
    expect(await db.queue_ops.count()).toBe(0);
    expect((await db.state_animais.get(animalId))?.payload.neonatal_setup).toMatchObject({ initial_weight_kg: 33, initial_weight_event_id: eventId });
    expect((await db.queue_gestures.get(tx))?.status).toBe("DONE");
  });
  it("preserves an optimistic lot while a separate initial movement is pending", async () => {
    const initialEvent = { ...event, source_task_id: null, payload: { fase: "neonatal", birth_event_id: "birth", mother_id: "mother" } };
    const initialDetail = { ...detail, peso_kg: 33 };
    const setup = { initial_weight_kg: 33, initial_weight_event_id: eventId, initial_weight_recorded_at: recorded };
    const initialAnimal = { ...animal, lote_id: "destination", payload: { neonatal_setup: setup } };
    command = buildCalfInitialWeightCommandOperation([base("eventos", "event-op", initialEvent), base("eventos_pesagem", "detail-op", initialDetail)], farm);
    command.calf_journey_local_snapshot = { event: initialEvent, detail: initialDetail, animal: initialAnimal, agenda: null, movement_event: null, movement_detail: null };
    await db.queue_ops.put(command);
    await db.queue_ops.put(base("movement_v1", "movement-op", { fazenda_id: farm, subject_id: animalId, event_id: "move", client_tx_id: tx }));
    await db.event_eventos.put(initialEvent as never); await db.event_eventos_pesagem.put(initialDetail as never); await db.state_animais.put(initialAnimal as never);
    await recordCalfJourneyResults(gesture, [command], [response("APPLIED")]);
    const { domain: _domain, command: _command, ...input } = command.record;
    remote.rpc.mockResolvedValue({ data: { fazenda_id: farm, event: initialEvent, weight: initialDetail, nutrition: null,
      animal: { ...initialAnimal, lote_id: null }, agenda: null, movement_event: null, movement_detail: null,
      receipt: { command: input, receipt: response("APPLIED").canonical_result } }, error: null });
    await reconcileCalfJourneyForFarm(farm);
    expect((await db.state_animais.get(animalId))?.lote_id).toBe("destination");
    expect(await db.queue_ops.get("movement-op")).toBeDefined();
    expect((await db.queue_gestures.get(tx))?.status).toBe("PENDING");
  });
  it("preserves and continues an independent movement when the initial weight is rejected", async () => {
    const initialEvent = { ...event, source_task_id: null, payload: { fase: "neonatal", birth_event_id: "birth", mother_id: "mother" } };
    const initialDetail = { ...detail, peso_kg: 33 };
    const initialAnimal = { ...animal, lote_id: "destination", payload: { neonatal_setup: { initial_weight_kg: 33, initial_weight_event_id: eventId, initial_weight_recorded_at: recorded } } };
    command = buildCalfInitialWeightCommandOperation([base("eventos", "event-op", initialEvent), base("eventos_pesagem", "detail-op", initialDetail)], farm);
    command.calf_journey_local_snapshot = { event: initialEvent, detail: initialDetail, animal: initialAnimal, agenda: null, movement_event: null, movement_detail: null };
    await db.queue_ops.put(command);
    await db.queue_ops.put(base("movement_v1", "movement-op", { fazenda_id: farm, subject_id: animalId, event_id: "move", client_tx_id: tx }));
    await db.event_eventos.put(initialEvent as never); await db.event_eventos_pesagem.put(initialDetail as never); await db.state_animais.put(initialAnimal as never);
    await recordCalfJourneyResults(gesture, [command], [response("CONFLICT")]);
    remote.rpc.mockResolvedValue({ data: { fazenda_id: farm, event: null, weight: null, nutrition: null,
      animal: { ...animal, payload: { neonatal_setup: {} } }, agenda: null, movement_event: null, movement_detail: null, receipt: null }, error: null });
    await reconcileCalfJourneyForFarm(farm);
    expect((await db.state_animais.get(animalId))?.lote_id).toBe("destination");
    expect((await db.state_animais.get(animalId))?.payload.neonatal_setup).not.toHaveProperty("initial_weight_kg");
    expect((await db.queue_ops.get("movement-op"))?.sync_state).not.toBe("REJECTED");
    expect((await db.queue_gestures.get(tx))?.status).toBe("PENDING");
  });
});
