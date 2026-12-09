import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/supabase", () => ({ supabase: { rpc: vi.fn() } }));
import { db } from "../db";
import { recordReproductionResults, reconcileReproductionForFarm, verifyReproductionSnapshot } from "../reproductionReconciliation";
import { supabase } from "@/lib/supabase";
import type { Gesture, Operation, SyncOperationResult } from "../types";

const farm = "farm", tx = "tx", opId = "op", eventId = "event";
const identity = { fazenda_id: farm, client_tx_id: tx, client_op_id: opId, event_id: eventId };
const op = { table: "reproduction_v1", action: "INSERT", client_op_id: opId, client_tx_id: tx, created_at: "2026-01-01", sync_state: "PENDING", record: { domain: "reproduction_v1", command: "apply_reproduction", contract_version: 1, fazenda_id: farm, client_tx_id: tx, client_op_id: opId, event: { id: eventId, animal_id: "cow", payload: {} }, detail: { tipo: "IA", macho_id: "bull", payload: {} } } } as Operation;
const gesture = { fazenda_id: farm, client_tx_id: tx, status: "PENDING", created_at: "2026-01-01", client_id: "client" } as Gesture;
const applied = { op_id: opId, status: "APPLIED", operation_identity: identity, canonical_result: { ...identity, status: "APPLIED" } } as SyncOperationResult;

beforeEach(async () => {
  await db.open();
  await Promise.all([db.queue_gestures.clear(), db.queue_ops.clear(), db.sync_reconcile_obligations.clear(), db.event_eventos.clear(), db.event_eventos_reproducao.clear(), db.queue_rejections.clear(), db.state_animais.clear(), db.ops_sanitario_agenda_v2.clear(), db.ops_sanitario_agenda_animais_v2.clear()]);
  vi.clearAllMocks();
  await db.queue_gestures.put(gesture);
  await db.queue_ops.put(op);
});

describe("reproductive command acknowledgement", () => {
  it("keeps the operation protected and records a durable obligation with the receipt", async () => {
    await recordReproductionResults(gesture, [op], [applied]);
    db.close(); await db.open();
    expect(await db.queue_ops.get(opId)).toMatchObject({ sync_state: "RECONCILE", reproduction_result: applied });
    expect(await db.sync_reconcile_obligations.get(`${farm}:reproduction-v1`)).toBeDefined();
    expect((await db.queue_gestures.get(tx))?.status).toBe("PENDING");
  });
  it("upgrades a legacy base-event acknowledgement with the authoritative command receipt", async () => {
    await db.queue_gestures.update(tx, { operation_results: [{ op_id: opId, status: "APPLIED", matched: true, recorded_at: "2026-01-01" }] });
    await recordReproductionResults(gesture, [op], [applied]);
    expect((await db.queue_gestures.get(tx))?.operation_results?.[0]).toMatchObject({ op_id: opId, canonical_result: { ...identity, status: "APPLIED" } });
  });
  it("keeps an unknown commit outcome retryable", async () => {
    await recordReproductionResults(gesture, [op], [{ op_id: opId, status: "RETRYABLE" }]);
    expect((await db.queue_ops.get(opId))?.sync_state).toBe("RETRYABLE");
    expect(await db.sync_reconcile_obligations.count()).toBe(0);
  });
  it("rejects a mismatched receipt without changing the queue", async () => {
    await expect(recordReproductionResults(gesture, [op], [{ ...applied, operation_identity: { ...identity, event_id: "other" } }])).rejects.toThrow("REPRODUCTION_RECEIPT_IDENTITY_MISMATCH");
    expect((await db.queue_ops.get(opId))?.sync_state).toBe("PENDING");
    expect(await db.sync_reconcile_obligations.count()).toBe(0);
  });
  it("requires the exact committed receipt and factual pair before convergence", () => {
    const { domain: _domain, command: _command, ...command } = op.record;
    const snapshot = { fazenda_id: farm, animal: { id: "cow", fazenda_id: farm }, evento: { id: eventId, fazenda_id: farm, animal_id: "cow", dominio: "reproducao", payload: {} }, detalhe: { evento_id: eventId, fazenda_id: farm, tipo: "IA", macho_id: "bull", payload: {} }, recibo: { command, receipt: { ...identity, status: "APPLIED" } } };
    const acknowledged = { ...op, reproduction_result: applied };
    expect(verifyReproductionSnapshot(farm, acknowledged, snapshot).outcome).toBe("APPLIED");
    expect(() => verifyReproductionSnapshot(farm, acknowledged, { ...snapshot, detalhe: null })).toThrow("REPRODUCTION_RECEIPT_UNOBSERVED");
    expect(() => verifyReproductionSnapshot(farm, acknowledged, { ...snapshot, detalhe: { ...snapshot.detalhe, deleted_at:"2026-01-02T00:00:00Z" } })).toThrow("REPRODUCTION_RECEIPT_UNOBSERVED");
    expect(() => verifyReproductionSnapshot(farm, acknowledged, { ...snapshot, recibo: { ...snapshot.recibo, command: { ...command, detail: { ...command.detail, macho_id: "other" } } } })).toThrow("REPRODUCTION_RECEIPT_UNOBSERVED");
  });
  it("installs observed facts and finishes the operation atomically after ACK", async () => {
    await recordReproductionResults(gesture, [op], [applied]);
    const { domain: _domain, command: _command, ...command } = op.record;
    vi.mocked(supabase.rpc).mockResolvedValue({ data: { fazenda_id: farm, animal: { id: "cow", fazenda_id: farm }, evento: { id: eventId, fazenda_id: farm, animal_id: "cow", dominio: "reproducao", payload: {} }, detalhe: { evento_id: eventId, fazenda_id: farm, tipo: "IA", macho_id: "bull", payload: {} }, recibo: { command, receipt: { ...identity, status: "APPLIED" } } }, error: null } as never);
    await reconcileReproductionForFarm(farm);
    expect(await db.queue_ops.get(opId)).toBeUndefined();
    expect(await db.event_eventos.get(eventId)).toMatchObject({ id: eventId, fazenda_id: farm });
    expect(await db.event_eventos_reproducao.get(eventId)).toMatchObject({ evento_id: eventId, tipo: "IA" });
    expect((await db.queue_gestures.get(tx))?.status).toBe("DONE");
    expect(await db.sync_reconcile_obligations.count()).toBe(0);
  });
  it("keeps the ACK and obligation if the snapshot is incomplete", async () => {
    await recordReproductionResults(gesture, [op], [applied]);
    vi.mocked(supabase.rpc).mockResolvedValue({ data: { fazenda_id: farm }, error: null } as never);
    await expect(reconcileReproductionForFarm(farm)).rejects.toThrow("REPRODUCTION_SNAPSHOT_INCOMPLETE");
    expect((await db.queue_ops.get(opId))?.sync_state).toBe("RECONCILE");
    expect(await db.sync_reconcile_obligations.get(`${farm}:reproduction-v1`)).toBeDefined();
  });
  it("does not overwrite a locally changed fact even if its transaction id is unchanged", async () => {
    await db.event_eventos.put({ ...op.record.event, fazenda_id: farm, client_tx_id: tx, payload: { changed: true } } as never);
    await recordReproductionResults(gesture, [op], [applied]);
    const { domain: _domain, command: _command, ...command } = op.record;
    vi.mocked(supabase.rpc).mockResolvedValue({ data: { fazenda_id: farm, animal: { id: "cow", fazenda_id: farm }, evento: { id: eventId, fazenda_id: farm, animal_id: "cow", dominio: "reproducao", payload: {} }, detalhe: { evento_id: eventId, fazenda_id: farm, tipo: "IA", macho_id: "bull", payload: {} }, recibo: { command, receipt: { ...identity, status: "APPLIED" } } }, error: null } as never);
    await expect(reconcileReproductionForFarm(farm)).rejects.toThrow("REPRODUCTION_LOCAL_FACT_CHANGED");
    expect((await db.event_eventos.get(eventId))?.payload).toEqual({ changed: true });
    expect((await db.queue_ops.get(opId))?.sync_state).toBe("RECONCILE");
  });
  it("preserves a field added locally after the command was queued", async () => {
    await db.event_eventos.put({ ...op.record.event, fazenda_id:farm, client_tx_id:tx, observacoes:"alteração posterior" } as never);
    await recordReproductionResults(gesture, [op], [applied]);
    const { domain: _domain, command: _command, ...command } = op.record;
    vi.mocked(supabase.rpc).mockResolvedValue({ data: { fazenda_id:farm, animal:{ id:"cow",fazenda_id:farm }, evento:{ id:eventId,fazenda_id:farm,animal_id:"cow",dominio:"reproducao",payload:{} }, detalhe:{ evento_id:eventId,fazenda_id:farm,tipo:"IA",macho_id:"bull",payload:{} }, recibo:{command,receipt:{...identity,status:"APPLIED"}} }, error:null } as never);
    await expect(reconcileReproductionForFarm(farm)).rejects.toThrow("REPRODUCTION_LOCAL_FACT_CHANGED");
    expect((await db.event_eventos.get(eventId))?.observacoes).toBe("alteração posterior");
    expect((await db.queue_ops.get(opId))?.sync_state).toBe("RECONCILE");
  });
  it("rolls back only this gesture's optimistic effects when the server rejects its fact", async () => {
    const before = { id: "cow", fazenda_id: farm, payload: { previous: true }, client_op_id: "older" };
    const companion = { table: "animais", action: "UPDATE", client_op_id: "companion", client_tx_id: tx, created_at: "2026-01-01", record: { id: "cow", fazenda_id: farm, payload: { pregnant: true, optional: undefined }, client_op_id: "companion", client_tx_id: tx }, before_snapshot: before } as Operation;
    await db.state_animais.put({ ...before, ...companion.record } as never);
    await db.event_eventos.put({ ...op.record.event, fazenda_id: farm, client_tx_id: tx } as never);
    await db.event_eventos_reproducao.put({ ...op.record.detail, evento_id: eventId, fazenda_id: farm, client_tx_id: tx } as never);
    await db.queue_ops.put(companion);
    const rejected = { op_id: opId, status: "REJECTED", operation_identity: identity, reason_code: "REPRODUCTION_FORBIDDEN" } as SyncOperationResult;
    await recordReproductionResults(gesture, [op], [rejected]);
    vi.mocked(supabase.rpc).mockResolvedValue({ data: { fazenda_id: farm, animal: before, evento: null, detalhe: null, recibo: null }, error: null } as never);
    await reconcileReproductionForFarm(farm);
    expect(await db.state_animais.get("cow")).toMatchObject(before);
    expect(await db.event_eventos.get(eventId)).toBeUndefined();
    expect(await db.event_eventos_reproducao.get(eventId)).toBeUndefined();
    expect((await db.queue_gestures.get(tx))?.status).toBe("REJECTED");
    expect(await db.queue_rejections.count()).toBeGreaterThan(0);
  });
  it("does not roll back a newer local animal update", async () => {
    const before = { id: "cow", fazenda_id: farm, payload: {}, client_op_id: "older" };
    const companion = { table: "animais", action: "UPDATE", client_op_id: "companion", client_tx_id: tx, created_at: "2026-01-01", record: { id: "cow", fazenda_id: farm, client_op_id: "companion" }, before_snapshot: before } as Operation;
    await db.state_animais.put({ ...before, client_op_id: "newer" } as never);
    await db.queue_ops.put(companion);
    await recordReproductionResults(gesture, [op], [{ op_id: opId, status: "REJECTED", operation_identity: identity }]);
    vi.mocked(supabase.rpc).mockResolvedValue({ data: { fazenda_id: farm, animal: before, evento: null, detalhe: null, recibo: null }, error: null } as never);
    await expect(reconcileReproductionForFarm(farm)).rejects.toThrow("REPRODUCTION_LOCAL_EFFECT_CHANGED");
    expect((await db.state_animais.get("cow"))?.client_op_id).toBe("newer");
    expect((await db.queue_ops.get(opId))?.sync_state).toBe("RECONCILE");
  });
  it.each(["UPDATE", "INSERT"] as const)("preserves a later companion %s mutation with the same identity", async (action) => {
    const before = { id: "cow", fazenda_id: farm, payload: { previous: true }, client_op_id: "older" };
    const record = { id: "cow", fazenda_id: farm, payload: { optimistic: true }, client_op_id: "companion", client_tx_id: tx };
    const companion = { table: "animais", action, client_op_id: "companion", client_tx_id: tx, created_at: "2026-01-01", record, ...(action === "UPDATE" ? { before_snapshot: before } : {}) } as Operation;
    await db.state_animais.put({ ...record, payload: { optimistic: true, later: true } } as never);
    await db.queue_ops.put(companion);
    await recordReproductionResults(gesture, [op], [{ op_id: opId, status: "REJECTED", operation_identity: identity }]);
    vi.mocked(supabase.rpc).mockResolvedValue({ data: { fazenda_id: farm, animal: before, evento: null, detalhe: null, recibo: null }, error: null } as never);
    await expect(reconcileReproductionForFarm(farm)).rejects.toThrow("REPRODUCTION_LOCAL_EFFECT_CHANGED");
    expect((await db.state_animais.get("cow"))?.payload).toEqual({ optimistic: true, later: true });
    expect((await db.queue_ops.get(opId))?.sync_state).toBe("RECONCILE");
  });
  it("removes an unchanged companion insert after rejection", async () => {
    const record = { id: "calf", fazenda_id: farm, payload: { original: true }, client_op_id: "companion", client_tx_id: tx };
    const companion = { table: "animais", action: "INSERT", client_op_id: "companion", client_tx_id: tx, created_at: "2026-01-01", record } as Operation;
    await db.state_animais.put(record as never);
    await db.queue_ops.put(companion);
    await recordReproductionResults(gesture, [op], [{ op_id: opId, status: "REJECTED", operation_identity: identity }]);
    vi.mocked(supabase.rpc).mockResolvedValue({ data: { fazenda_id: farm, animal: { id: "cow", fazenda_id: farm }, evento: null, detalhe: null, recibo: null }, error: null } as never);
    await reconcileReproductionForFarm(farm);
    expect(await db.state_animais.get("calf")).toBeUndefined();
    expect(await db.queue_ops.get(opId)).toBeUndefined();
    expect((await db.queue_gestures.get(tx))?.status).toBe("REJECTED");
  });
  it("preserves linked neonatal agenda until its rollback is safely reconciled", async () => {
    await db.ops_sanitario_agenda_v2.put({ id: "agenda", fazenda_id: farm, client_tx_id: tx, metadata: { birth_event_id: eventId } } as never);
    await recordReproductionResults(gesture, [op], [{ op_id: opId, status: "REJECTED", operation_identity: identity }]);
    vi.mocked(supabase.rpc).mockResolvedValue({ data: { fazenda_id: farm, animal: { id: "cow", fazenda_id: farm }, evento: null, detalhe: null, recibo: null }, error: null } as never);
    await expect(reconcileReproductionForFarm(farm)).rejects.toThrow("REPRODUCTION_AUXILIARY_RECONCILIATION_REQUIRED");
    expect(await db.ops_sanitario_agenda_v2.get("agenda")).toBeDefined();
    expect((await db.queue_ops.get(opId))?.sync_state).toBe("RECONCILE");
  });
  it("does not erase legacy companion effects whose remote outcome is unknown", async () => {
    await db.queue_ops.update(opId, { reproduction_legacy: true });
    const legacy = (await db.queue_ops.get(opId))!;
    const calf = { table: "animais", action: "INSERT", client_op_id: "calf-op", client_tx_id: tx, created_at: "2026-01-01", record: { id: "calf", fazenda_id: farm, client_op_id: "calf-op", client_tx_id: tx } } as Operation;
    await db.queue_ops.put(calf); await db.state_animais.put(calf.record as never);
    await recordReproductionResults(gesture, [legacy], [{ op_id: opId, status: "REJECTED", operation_identity: identity }]);
    vi.mocked(supabase.rpc).mockResolvedValue({ data: { fazenda_id: farm, animal: { id: "cow", fazenda_id: farm }, evento: null, detalhe: null, recibo: null }, error: null } as never);
    await expect(reconcileReproductionForFarm(farm)).rejects.toThrow("REPRODUCTION_LEGACY_EFFECT_REVIEW_REQUIRED");
    expect(await db.state_animais.get("calf")).toBeDefined();
    expect(await db.queue_ops.get("calf-op")).toBeDefined();
  });
  it("removes unchanged neonatal intentions created with a rejected birth", async () => {
    const agenda = { id: "agenda", fazenda_id: farm, client_tx_id: tx, metadata: { birth_event_id: eventId }, status: "programada", revision: 0 };
    const participant = { agenda_id: "agenda", animal_id: "calf", fazenda_id: farm, planned_status: "planejado", metadata: { birth_event_id: eventId } };
    await db.ops_sanitario_agenda_v2.put(agenda as never);
    await db.ops_sanitario_agenda_animais_v2.put(participant as never);
    await db.queue_ops.update(opId, { reproduction_local_agendas: [{ agenda, animal: participant, queueOp: null }] } as never);
    const updated = (await db.queue_ops.get(opId))!;
    await recordReproductionResults(gesture, [updated], [{ op_id: opId, status: "REJECTED", operation_identity: identity }]);
    vi.mocked(supabase.rpc).mockResolvedValue({ data: { fazenda_id: farm, animal: { id: "cow", fazenda_id: farm }, evento: null, detalhe: null, recibo: null }, error: null } as never);
    await reconcileReproductionForFarm(farm);
    expect(await db.ops_sanitario_agenda_v2.get("agenda")).toBeUndefined();
    expect(await db.ops_sanitario_agenda_animais_v2.get(["agenda", "calf"])).toBeUndefined();
    expect((await db.queue_gestures.get(tx))?.status).toBe("REJECTED");
  });
  it("preserves neonatal effects if a later operation appears while the snapshot is fetched", async () => {
    const agenda = { id: "agenda", fazenda_id: farm, client_tx_id: tx, metadata: { birth_event_id: eventId }, status: "programada", revision: 0 };
    const participant = { agenda_id: "agenda", animal_id: "calf", fazenda_id: farm, planned_status: "planejado", metadata: { birth_event_id: eventId } };
    await db.ops_sanitario_agenda_v2.put(agenda as never); await db.ops_sanitario_agenda_animais_v2.put(participant as never);
    await db.queue_ops.update(opId, { reproduction_local_agendas: [{ agenda, animal: participant, queueOp: null }] } as never);
    await recordReproductionResults(gesture, [(await db.queue_ops.get(opId))!], [{ op_id: opId, status: "REJECTED", operation_identity: identity }]);
    let release!: () => void, started!: () => void;
    const waiting = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    vi.mocked(supabase.rpc).mockImplementationOnce(async () => { started(); await gate; return { data: { fazenda_id: farm, animal: { id: "cow", fazenda_id: farm }, evento: null, detalhe: null, recibo: null }, error: null } as never; });
    const reconciliation = reconcileReproductionForFarm(farm);
    await waiting;
    await db.queue_ops.put({ client_op_id: "later", client_tx_id: "later-tx", table: "eventos", action: "INSERT", record: { fazenda_id: farm, animal_id: "calf" }, created_at: "2026-01-02" } as never);
    release();
    await expect(reconciliation).rejects.toThrow("REPRODUCTION_AUXILIARY_RECONCILIATION_REQUIRED");
    expect(await db.ops_sanitario_agenda_v2.get("agenda")).toBeDefined();
  });
});
