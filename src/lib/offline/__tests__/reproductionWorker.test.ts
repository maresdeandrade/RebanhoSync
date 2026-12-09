/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { webcrypto } from "node:crypto";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
const remote = vi.hoisted(() => ({ snapshot: null as unknown }));
vi.mock("@/lib/supabase", () => ({ supabase: { rpc: vi.fn(async () => ({ data: remote.snapshot, error: null })), auth: { getSession: vi.fn(async () => ({ data: { session: { access_token: "test", expires_at: 9999999999, user: { id: "owner" } } }, error: null })) } } }));
import { db } from "../db";
import { createGesture } from "../ops";
import { establishLocalOwnership } from "../ownership";
import { processGesture } from "../syncWorker";
import { recoverLegacyReproductionGesture } from "../reproductionLegacyRecovery";
import { assessReproductionPredecessors } from "../reproductionCommand";

const farm = "10000000-0000-4000-8000-000000000001", animal = "20000000-0000-4000-8000-000000000001", event = "30000000-0000-4000-8000-000000000001", bull = "40000000-0000-4000-8000-000000000001";
beforeEach(async () => {
  vi.stubGlobal("crypto", webcrypto); remote.snapshot = null;
  await db.open(); await Promise.all(db.tables.map(table => table.clear()));
  localStorage.clear(); localStorage.setItem("gestao_agro_active_fazenda_id", farm);
  await establishLocalOwnership({ user: { id: "owner" } } as never);
});
afterEach(() => vi.unstubAllGlobals());

it("sends one atomic command, observes its receipt and completes the gesture", async () => {
  const tx = await createGesture(farm, [
    { table: "eventos", action: "INSERT", record: { id: event, dominio: "reproducao", animal_id: animal, occurred_at: "2026-01-01T12:00:00Z", payload: {} } },
    { table: "eventos_reproducao", action: "INSERT", record: { evento_id: event, tipo: "IA", macho_id: bull, payload: { schema_version: 1 } } },
  ]);
  const op = (await db.queue_ops.where("client_tx_id").equals(tx).toArray())[0];
  const identity = { fazenda_id: farm, event_id: event, client_tx_id: tx, client_op_id: op.client_op_id };
  const receipt = { ...identity, status: "APPLIED", replayed: false };
  const { domain: _domain, command: _command, ...command } = op.record;
  remote.snapshot = { fazenda_id: farm, animal: { id: animal, fazenda_id: farm }, evento: op.record.event, detalhe: op.record.detail, recibo: { command, receipt } };
  const send = vi.fn(async () => new Response(JSON.stringify({ results: [{ op_id: op.client_op_id, status: "APPLIED", operation_identity: identity, canonical_result: receipt }] }), { status: 200 }));
  vi.stubGlobal("fetch", send);
  await processGesture((await db.queue_gestures.get(tx))!);
  const sent = JSON.parse(String(send.mock.calls[0]?.[1]?.body));
  expect(sent.ops).toEqual([op.record]);
  expect(await db.queue_ops.get(op.client_op_id)).toBeUndefined();
  expect((await db.queue_gestures.get(tx))?.status).toBe("DONE");
});

it("does not send a later animal command while its predecessor is unresolved", async () => {
  const draft = (id: string) => [
    { table: "eventos", action: "INSERT" as const, record: { id, dominio: "reproducao", animal_id: animal, occurred_at: "2026-01-01T12:00:00Z", payload: {} } },
    { table: "eventos_reproducao", action: "INSERT" as const, record: { evento_id: id, tipo: "IA", macho_id: bull, payload: { schema_version: 1 } } },
  ];
  const first = await createGesture(farm, draft(event));
  const next = await createGesture(farm, draft("50000000-0000-4000-8000-000000000001"));
  const send = vi.fn(); vi.stubGlobal("fetch", send);
  await processGesture((await db.queue_gestures.get(next))!);
  expect(send).not.toHaveBeenCalled();
  expect((await db.queue_gestures.get(next))?.last_error).toBe("REPRODUCTION_PREDECESSOR_PENDING");
  expect((await db.queue_ops.where("client_tx_id").equals(first).toArray())[0].sync_state).toBe("PENDING");
});

it("retries a lost ACK with the same command after restarting the local database", async () => {
  const tx = await createGesture(farm, [
    { table: "eventos", action: "INSERT", record: { id: event, dominio: "reproducao", animal_id: animal, occurred_at: "2026-01-01T12:00:00Z", payload: {} } },
    { table: "eventos_reproducao", action: "INSERT", record: { evento_id: event, tipo: "IA", macho_id: bull, payload: { schema_version: 1 } } },
  ]);
  const op = (await db.queue_ops.where("client_tx_id").equals(tx).toArray())[0];
  const identity = { fazenda_id: farm, event_id: event, client_tx_id: tx, client_op_id: op.client_op_id };
  const receipt = { ...identity, status: "APPLIED", replayed: true };
  const { domain: _domain, command: _command, ...command } = op.record;
  remote.snapshot = { fazenda_id: farm, animal: { id: animal, fazenda_id: farm }, evento: op.record.event, detalhe: op.record.detail, recibo: { command, receipt } };
  const send = vi.fn().mockRejectedValueOnce(new Error("network unavailable")).mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ op_id: op.client_op_id, status: "APPLIED", operation_identity: identity, canonical_result: receipt }] }), { status: 200 }));
  vi.stubGlobal("fetch", send);
  await processGesture((await db.queue_gestures.get(tx))!);
  db.close(); await db.open();
  expect((await db.queue_ops.get(op.client_op_id))?.record).toEqual(op.record);
  await db.queue_gestures.update(tx, { status: "PENDING", next_attempt_at: undefined });
  await db.queue_ops.update(op.client_op_id, { next_attempt_at: undefined });
  await processGesture((await db.queue_gestures.get(tx))!);
  expect(send).toHaveBeenCalledTimes(2);
  expect(JSON.parse(String(send.mock.calls[0][1].body)).ops).toEqual(JSON.parse(String(send.mock.calls[1][1].body)).ops);
  expect(await db.queue_ops.get(op.client_op_id)).toBeUndefined();
  expect((await db.queue_gestures.get(tx))?.status).toBe("DONE");
});

it("holds the animal projection while the fact is sent and reconciled", async () => {
  await db.state_animais.put({ id: animal, fazenda_id: farm, payload: {}, revision: 1 } as never);
  const tx = await createGesture(farm, [
    { table: "eventos", action: "INSERT", record: { id: event, dominio: "reproducao", animal_id: animal, occurred_at: "2026-01-01T12:00:00Z", payload: {} } },
    { table: "eventos_reproducao", action: "INSERT", record: { evento_id: event, tipo: "IA", macho_id: bull, payload: { schema_version: 1 } } },
    { table: "animais", action: "UPDATE", record: { id: animal, payload: { projection: true } } },
  ]);
  const queued = await db.queue_ops.where("client_tx_id").equals(tx).toArray();
  const op = queued.find(item => item.table === "reproduction_v1")!;
  const identity = { fazenda_id: farm, event_id: event, client_tx_id: tx, client_op_id: op.client_op_id };
  const receipt = { ...identity, status: "APPLIED" };
  const { domain: _domain, command: _command, ...command } = op.record;
  remote.snapshot = { fazenda_id: farm, animal: { id: animal, fazenda_id: farm }, evento: op.record.event, detalhe: op.record.detail, recibo: { command, receipt } };
  const send = vi.fn(async () => new Response(JSON.stringify({ results: [{ op_id: op.client_op_id, status: "APPLIED", operation_identity: identity, canonical_result: receipt }] }), { status: 200 }));
  vi.stubGlobal("fetch", send);
  await processGesture((await db.queue_gestures.get(tx))!);
  const sent = JSON.parse(String(send.mock.calls[0]?.[1]?.body));
  expect(sent.ops).toEqual([op.record]);
  expect((await db.queue_ops.where("client_tx_id").equals(tx).toArray()).map(item => item.table)).toEqual(["animais"]);
  expect((await db.queue_gestures.get(tx))?.status).toBe("PENDING");
});

it("preserves legacy reproductive writes for recovery instead of sending generic mutations", async () => {
  const tx = "60000000-0000-4000-8000-000000000001", opId = "70000000-0000-4000-8000-000000000001";
  await db.queue_gestures.put({ client_tx_id: tx, fazenda_id: farm, client_id: "old", status: "PENDING", created_at: "2026-01-01" } as never);
  await db.queue_ops.put({ client_op_id: opId, client_tx_id: tx, table: "eventos", action: "INSERT", record: { id: event, fazenda_id: farm, dominio: "reproducao", animal_id: animal }, created_at: "2026-01-01" } as never);
  const send = vi.fn(); vi.stubGlobal("fetch", send);
  await processGesture((await db.queue_gestures.get(tx))!);
  expect(send).not.toHaveBeenCalled();
  expect(await db.queue_ops.get(opId)).toMatchObject({ sync_state: "BLOCKED_DEPENDENCY", blocked_reason: "REPRODUCTION_LEGACY_RECONCILIATION_REQUIRED" });
  expect((await db.queue_gestures.get(tx))?.status).toBe("PENDING");
});

it("preserves a rejected legacy sibling while blocking unresolved legacy work", async () => {
  const tx = "60000000-0000-4000-8000-000000000099";
  const rejected = { client_op_id: "rejected-legacy", client_tx_id: tx, table: "eventos", action: "INSERT", record: { id: event, dominio: "reproducao" }, created_at: "2026-01-01", sync_state: "REJECTED", blocked_reason: "ORIGINAL_REJECTION" } as const;
  const pending = { client_op_id: "pending-legacy", client_tx_id: tx, table: "eventos_reproducao", action: "INSERT", record: { evento_id: event }, created_at: "2026-01-01", sync_state: "PENDING" } as const;
  await db.queue_gestures.put({ client_tx_id: tx, fazenda_id: farm, client_id: "old", status: "PENDING", created_at: "2026-01-01" } as never);
  await db.queue_ops.bulkPut([rejected, pending] as never);
  const send = vi.fn(); vi.stubGlobal("fetch", send);
  await processGesture((await db.queue_gestures.get(tx))!);
  expect(send).not.toHaveBeenCalled();
  expect(await db.queue_ops.get(rejected.client_op_id)).toEqual(rejected);
  expect(await db.queue_ops.get(pending.client_op_id)).toMatchObject({ sync_state: "BLOCKED_DEPENDENCY", blocked_reason: "REPRODUCTION_LEGACY_RECONCILIATION_REQUIRED" });
  expect((await db.queue_gestures.get(tx))?.status).toBe("PENDING");
});

it("converts an intact legacy pair only after an authenticated snapshot proves the remote identity absent", async () => {
  const tx = "60000000-0000-4000-8000-000000000002", eventOp = "70000000-0000-4000-8000-000000000002", detailOp = "80000000-0000-4000-8000-000000000002";
  const eventRecord = { id: event, fazenda_id: farm, dominio: "reproducao", animal_id: animal, occurred_at: "2026-01-01T12:00:00Z", client_op_id: eventOp, client_tx_id: tx, payload: {} };
  const detailRecord = { evento_id: event, fazenda_id: farm, tipo: "IA", macho_id: bull, client_op_id: detailOp, client_tx_id: tx, payload: { schema_version: 1 } };
  await db.queue_gestures.put({ client_tx_id: tx, fazenda_id: farm, client_id: "old", status: "PENDING", created_at: "2026-01-01" } as never);
  await db.queue_ops.bulkPut([{ client_op_id: eventOp, client_tx_id: tx, table: "eventos", action: "INSERT", record: eventRecord, created_at: "2026-01-01" }, { client_op_id: detailOp, client_tx_id: tx, table: "eventos_reproducao", action: "INSERT", record: detailRecord, created_at: "2026-01-01" }] as never[]);
  await db.event_eventos.put(eventRecord as never); await db.event_eventos_reproducao.put(detailRecord as never);
  remote.snapshot = { fazenda_id: farm, animal: { id: animal, fazenda_id: farm }, evento: null, detalhe: null, recibo: null };
  expect(await recoverLegacyReproductionGesture((await db.queue_gestures.get(tx))!)).toBe(true);
  expect(await db.queue_ops.where("client_tx_id").equals(tx).toArray()).toMatchObject([{ table: "reproduction_v1", client_op_id: eventOp, record: { event: eventRecord, detail: detailRecord } }]);
  expect(await db.event_eventos.get(event)).toMatchObject(eventRecord);
  expect(await db.event_eventos_reproducao.get(event)).toMatchObject(detailRecord);
});

it("does not replace legacy queue entries when the remote event already exists", async () => {
  const tx = "60000000-0000-4000-8000-000000000003", eventOp = "70000000-0000-4000-8000-000000000003", detailOp = "80000000-0000-4000-8000-000000000003";
  const eventRecord = { id: event, fazenda_id: farm, dominio: "reproducao", animal_id: animal, occurred_at: "2026-01-01T12:00:00Z", client_op_id: eventOp, client_tx_id: tx, payload: {} };
  const detailRecord = { evento_id: event, fazenda_id: farm, tipo: "IA", macho_id: bull, client_op_id: detailOp, client_tx_id: tx, payload: {} };
  await db.queue_gestures.put({ client_tx_id: tx, fazenda_id: farm, client_id: "old", status: "PENDING", created_at: "2026-01-01" } as never);
  await db.queue_ops.bulkPut([{ client_op_id: eventOp, client_tx_id: tx, table: "eventos", action: "INSERT", record: eventRecord, created_at: "2026-01-01" }, { client_op_id: detailOp, client_tx_id: tx, table: "eventos_reproducao", action: "INSERT", record: detailRecord, created_at: "2026-01-01" }] as never[]);
  remote.snapshot = { fazenda_id: farm, animal: { id: animal, fazenda_id: farm }, evento: eventRecord, detalhe: null, recibo: null };
  expect(await recoverLegacyReproductionGesture((await db.queue_gestures.get(tx))!)).toBe(false);
  expect(await db.queue_ops.where("client_tx_id").equals(tx).count()).toBe(2);
});

it("reconciles an already committed legacy event and detail only after matching both facts", async () => {
  const tx = "60000000-0000-4000-8000-000000000005", eventOp = "70000000-0000-4000-8000-000000000005", detailOp = "80000000-0000-4000-8000-000000000005";
  const eventRecord = { id: event, fazenda_id: farm, dominio: "reproducao", animal_id: animal, occurred_at: "2026-01-01T12:00:00Z", client_op_id: eventOp, client_tx_id: tx, payload: {} };
  const detailRecord = { evento_id: event, fazenda_id: farm, tipo: "IA", macho_id: bull, client_op_id: detailOp, client_tx_id: tx, payload: {} };
  await db.queue_gestures.put({ client_tx_id: tx, fazenda_id: farm, client_id: "old", status: "PENDING", created_at: "2026-01-01" } as never);
  await db.queue_ops.bulkPut([{ client_op_id: eventOp, client_tx_id: tx, table: "eventos", action: "INSERT", record: eventRecord, created_at: "2026-01-01" }, { client_op_id: detailOp, client_tx_id: tx, table: "eventos_reproducao", action: "INSERT", record: detailRecord, created_at: "2026-01-01" }] as never[]);
  await db.event_eventos.put(eventRecord as never); await db.event_eventos_reproducao.put(detailRecord as never);
  remote.snapshot = { fazenda_id: farm, animal: { id: animal, fazenda_id: farm }, evento: eventRecord, detalhe: detailRecord, recibo: null };
  expect(await recoverLegacyReproductionGesture((await db.queue_gestures.get(tx))!)).toBe(true);
  expect(await db.queue_ops.where("client_tx_id").equals(tx).count()).toBe(0);
  expect((await db.queue_gestures.get(tx))?.status).toBe("DONE");
  expect((await db.queue_gestures.get(tx))?.operation_results).toEqual(expect.arrayContaining([expect.objectContaining({ op_id: eventOp, status: "APPLIED", reproduction_legacy_confirmed: true }), expect.objectContaining({ op_id: detailOp, status: "APPLIED", reproduction_legacy_confirmed: true })]));
  expect(await db.event_eventos.get(event)).toMatchObject(eventRecord);
});

it("preserves a local legacy fact changed after it was queued", async () => {
  const tx = "60000000-0000-4000-8000-000000000015", eventOp = "70000000-0000-4000-8000-000000000015", detailOp = "80000000-0000-4000-8000-000000000015";
  const eventRecord = { id: event, fazenda_id: farm, dominio: "reproducao", animal_id: animal, occurred_at: "2026-01-01T12:00:00Z", client_op_id: eventOp, client_tx_id: tx, payload: {} };
  const detailRecord = { evento_id: event, fazenda_id: farm, tipo: "IA", macho_id: bull, client_op_id: detailOp, client_tx_id: tx, payload: {} };
  await db.queue_gestures.put({ client_tx_id: tx, fazenda_id: farm, client_id: "old", status: "PENDING", created_at: "2026-01-01" } as never);
  await db.queue_ops.bulkPut([{ client_op_id: eventOp, client_tx_id: tx, table: "eventos", action: "INSERT", record: eventRecord, created_at: "2026-01-01" }, { client_op_id: detailOp, client_tx_id: tx, table: "eventos_reproducao", action: "INSERT", record: detailRecord, created_at: "2026-01-01" }] as never[]);
  await db.event_eventos.put({ ...eventRecord, observacoes: "alteração local" } as never); await db.event_eventos_reproducao.put(detailRecord as never);
  remote.snapshot = { fazenda_id: farm, animal: { id: animal, fazenda_id: farm }, evento: eventRecord, detalhe: detailRecord, recibo: null };
  expect(await recoverLegacyReproductionGesture((await db.queue_gestures.get(tx))!)).toBe(false);
  expect((await db.event_eventos.get(event))?.observacoes).toBe("alteração local");
  expect(await db.queue_ops.where("client_tx_id").equals(tx).count()).toBe(2);
});

it("does not accept a legacy match that adds an unrequested correction link", async () => {
  const tx = "60000000-0000-4000-8000-000000000006", eventOp = "70000000-0000-4000-8000-000000000006", detailOp = "80000000-0000-4000-8000-000000000006";
  const eventRecord = { id: event, fazenda_id: farm, dominio: "reproducao", animal_id: animal, occurred_at: "2026-01-01T12:00:00Z", client_op_id: eventOp, client_tx_id: tx, payload: {} };
  const detailRecord = { evento_id: event, fazenda_id: farm, tipo: "IA", macho_id: bull, client_op_id: detailOp, client_tx_id: tx, payload: {} };
  await db.queue_gestures.put({ client_tx_id: tx, fazenda_id: farm, client_id: "old", status: "PENDING", created_at: "2026-01-01" } as never);
  await db.queue_ops.bulkPut([{ client_op_id: eventOp, client_tx_id: tx, table: "eventos", action: "INSERT", record: eventRecord, created_at: "2026-01-01" }, { client_op_id: detailOp, client_tx_id: tx, table: "eventos_reproducao", action: "INSERT", record: detailRecord, created_at: "2026-01-01" }] as never[]);
  await db.event_eventos.put(eventRecord as never); await db.event_eventos_reproducao.put(detailRecord as never);
  remote.snapshot = { fazenda_id: farm, animal: { id: animal, fazenda_id: farm }, evento: { ...eventRecord, corrige_evento_id: "other" }, detalhe: detailRecord, recibo: null };
  expect(await recoverLegacyReproductionGesture((await db.queue_gestures.get(tx))!)).toBe(false);
  expect(await db.queue_ops.where("client_tx_id").equals(tx).count()).toBe(2);
});

it("does not confirm a legacy detail that was deleted remotely", async () => {
  const tx = "60000000-0000-4000-8000-000000000016", eventOp = "70000000-0000-4000-8000-000000000016", detailOp = "80000000-0000-4000-8000-000000000016";
  const eventRecord = { id:event, fazenda_id:farm, dominio:"reproducao", animal_id:animal, occurred_at:"2026-01-01T12:00:00Z", client_op_id:eventOp, client_tx_id:tx, payload:{} };
  const detailRecord = { evento_id:event, fazenda_id:farm, tipo:"IA", macho_id:bull, client_op_id:detailOp, client_tx_id:tx, payload:{} };
  await db.queue_gestures.put({client_tx_id:tx,fazenda_id:farm,client_id:"old",status:"PENDING",created_at:"2026-01-01"} as never);
  await db.queue_ops.bulkPut([{client_op_id:eventOp,client_tx_id:tx,table:"eventos",action:"INSERT",record:eventRecord,created_at:"2026-01-01"},{client_op_id:detailOp,client_tx_id:tx,table:"eventos_reproducao",action:"INSERT",record:detailRecord,created_at:"2026-01-01"}] as never[]);
  await db.event_eventos.put(eventRecord as never); await db.event_eventos_reproducao.put(detailRecord as never);
  remote.snapshot={fazenda_id:farm,animal:{id:animal,fazenda_id:farm},evento:eventRecord,detalhe:{...detailRecord,deleted_at:"2026-01-02T00:00:00Z"},recibo:null};
  expect(await recoverLegacyReproductionGesture((await db.queue_gestures.get(tx))!)).toBe(false);
  expect(await db.queue_ops.where("client_tx_id").equals(tx).count()).toBe(2);
});

it("recovers a legacy detail after the base event was already acknowledged", async () => {
  const tx = "60000000-0000-4000-8000-000000000007", eventOp = "70000000-0000-4000-8000-000000000007", detailOp = "80000000-0000-4000-8000-000000000007";
  const eventRecord = { id: event, fazenda_id: farm, dominio: "reproducao", animal_id: animal, occurred_at: "2026-01-01T12:00:00Z", client_op_id: eventOp, client_tx_id: tx, client_recorded_at: "2026-01-01T12:00:00Z", payload: {} };
  const detailRecord = { evento_id: event, fazenda_id: farm, tipo: "IA", macho_id: bull, client_op_id: detailOp, client_tx_id: tx, client_recorded_at: "2026-01-01T12:00:00Z", payload: {} };
  await db.queue_gestures.put({ client_tx_id: tx, fazenda_id: farm, client_id: "old", status: "PENDING", created_at: "2026-01-01", operation_results: [{ op_id: eventOp, status: "APPLIED", matched: true, recorded_at: "2026-01-01" }] } as never);
  await db.queue_ops.put({ client_op_id: detailOp, client_tx_id: tx, table: "eventos_reproducao", action: "INSERT", record: detailRecord, created_at: "2026-01-01" } as never);
  await db.event_eventos.put(eventRecord as never); await db.event_eventos_reproducao.put(detailRecord as never);
  remote.snapshot = { fazenda_id: farm, animal: { id: animal, fazenda_id: farm }, evento: eventRecord, detalhe: detailRecord, recibo: null };
  expect(await recoverLegacyReproductionGesture((await db.queue_gestures.get(tx))!)).toBe(true);
  expect(await db.queue_ops.where("client_tx_id").equals(tx).count()).toBe(0);
  expect((await db.queue_gestures.get(tx))?.status).toBe("DONE");
});

it("converts a pending legacy detail when its identical base fact is already remote", async () => {
  const tx = "60000000-0000-4000-8000-000000000008", eventOp = "70000000-0000-4000-8000-000000000008", detailOp = "80000000-0000-4000-8000-000000000008";
  const eventRecord = { id: event, fazenda_id: farm, dominio: "reproducao", animal_id: animal, occurred_at: "2026-01-01T12:00:00Z", client_id: "old", client_op_id: eventOp, client_tx_id: tx, client_recorded_at: "2026-01-01T12:00:00Z", payload: {} };
  const detailRecord = { evento_id: event, fazenda_id: farm, tipo: "IA", macho_id: bull, client_op_id: detailOp, client_tx_id: tx, client_recorded_at: "2026-01-01T12:00:00Z", payload: {} };
  await db.queue_gestures.put({ client_tx_id: tx, fazenda_id: farm, client_id: "old", status: "PENDING", created_at: "2026-01-01", operation_results: [{ op_id: eventOp, status: "APPLIED", matched: true, recorded_at: "2026-01-01" }] } as never);
  await db.queue_ops.put({ client_op_id: detailOp, client_tx_id: tx, table: "eventos_reproducao", action: "INSERT", record: detailRecord, created_at: "2026-01-01" } as never);
  await db.event_eventos.put(eventRecord as never); await db.event_eventos_reproducao.put(detailRecord as never);
  remote.snapshot = { fazenda_id: farm, animal: { id: animal, fazenda_id: farm }, evento: eventRecord, detalhe: null, recibo: null };
  expect(await recoverLegacyReproductionGesture((await db.queue_gestures.get(tx))!)).toBe(true);
  expect(await db.queue_ops.where("client_tx_id").equals(tx).toArray()).toMatchObject([{ table: "reproduction_v1", client_op_id: eventOp, record: { event: eventRecord, detail: detailRecord } }]);
  expect(await db.event_eventos.get(event)).toMatchObject(eventRecord);
});

it("recovers an intact legacy pair during a worker pass without sending it prematurely", async () => {
  const tx = "60000000-0000-4000-8000-000000000004", eventOp = "70000000-0000-4000-8000-000000000004", detailOp = "80000000-0000-4000-8000-000000000004";
  const eventRecord = { id: event, fazenda_id: farm, dominio: "reproducao", animal_id: animal, occurred_at: "2026-01-01T12:00:00Z", client_op_id: eventOp, client_tx_id: tx, payload: {} };
  const detailRecord = { evento_id: event, fazenda_id: farm, tipo: "IA", macho_id: bull, client_op_id: detailOp, client_tx_id: tx, payload: {} };
  await db.queue_gestures.put({ client_tx_id: tx, fazenda_id: farm, client_id: "old", status: "PENDING", created_at: "2026-01-01" } as never);
  await db.queue_ops.bulkPut([{ client_op_id: eventOp, client_tx_id: tx, table: "eventos", action: "INSERT", record: eventRecord, created_at: "2026-01-01" }, { client_op_id: detailOp, client_tx_id: tx, table: "eventos_reproducao", action: "INSERT", record: detailRecord, created_at: "2026-01-01" }] as never[]);
  await db.event_eventos.put(eventRecord as never); await db.event_eventos_reproducao.put(detailRecord as never);
  remote.snapshot = { fazenda_id: farm, animal: { id: animal, fazenda_id: farm }, evento: null, detalhe: null, recibo: null };
  const send = vi.fn(); vi.stubGlobal("fetch", send);
  await processGesture((await db.queue_gestures.get(tx))!);
  expect(send).not.toHaveBeenCalled();
  expect((await db.queue_ops.where("client_tx_id").equals(tx).toArray()).map(item => item.table)).toEqual(["reproduction_v1"]);
  expect((await db.queue_gestures.get(tx))?.status).toBe("PENDING");
});

it("keeps new work behind a legacy predecessor until both old facts are observed", async () => {
  const tx = "60000000-0000-4000-8000-000000000009", eventOp = "70000000-0000-4000-8000-000000000009", detailOp = "80000000-0000-4000-8000-000000000009";
  const eventRecord = { id: event, fazenda_id: farm, dominio: "reproducao", animal_id: animal, occurred_at: "2026-01-01T12:00:00Z", client_op_id: eventOp, client_tx_id: tx, payload: {} };
  const detailRecord = { evento_id: event, fazenda_id: farm, tipo: "IA", macho_id: bull, client_op_id: detailOp, client_tx_id: tx, payload: {} };
  await db.queue_gestures.put({ client_tx_id: tx, fazenda_id: farm, client_id: "old", status: "PENDING", created_at: "2026-01-01" } as never);
  await db.queue_ops.bulkPut([{ client_op_id: eventOp, client_tx_id: tx, table: "eventos", action: "INSERT", record: eventRecord, created_at: "2026-01-01" }, { client_op_id: detailOp, client_tx_id: tx, table: "eventos_reproducao", action: "INSERT", record: detailRecord, created_at: "2026-01-01" }] as never[]);
  await db.event_eventos.put(eventRecord as never); await db.event_eventos_reproducao.put(detailRecord as never);
  const laterId = "50000000-0000-4000-8000-000000000009";
  const laterTx = await createGesture(farm, [
    { table: "eventos", action: "INSERT", record: { id: laterId, dominio: "reproducao", animal_id: animal, occurred_at: "2026-02-01T12:00:00Z", payload: {} } },
    { table: "eventos_reproducao", action: "INSERT", record: { evento_id: laterId, tipo: "IA", macho_id: bull, payload: {} } },
  ]);
  const later = (await db.queue_ops.where("client_tx_id").equals(laterTx).toArray())[0];
  expect(later.reproduction_predecessors).toEqual([{ client_tx_id: tx, client_op_id: eventOp, event_id: event }]);
  expect(await assessReproductionPredecessors(later)).toBe("WAIT");
  remote.snapshot = { fazenda_id: farm, animal: { id: animal, fazenda_id: farm }, evento: eventRecord, detalhe: detailRecord, recibo: null };
  expect(await recoverLegacyReproductionGesture((await db.queue_gestures.get(tx))!)).toBe(true);
  expect(await assessReproductionPredecessors(later)).toBe("READY");
});

it("tracks a legacy predecessor even when only its detail remains queued", async () => {
  const tx = "60000000-0000-4000-8000-000000000010", eventOp = "70000000-0000-4000-8000-000000000010", detailOp = "80000000-0000-4000-8000-000000000010";
  const eventRecord = { id: event, fazenda_id: farm, dominio: "reproducao", animal_id: animal, occurred_at: "2026-01-01T12:00:00Z", client_op_id: eventOp, client_tx_id: tx, client_recorded_at: "2026-01-01T12:00:00Z", payload: {} };
  const detailRecord = { evento_id: event, fazenda_id: farm, tipo: "IA", macho_id: bull, client_op_id: detailOp, client_tx_id: tx, client_recorded_at: "2026-01-01T12:00:00Z", payload: {} };
  await db.queue_gestures.put({ client_tx_id: tx, fazenda_id: farm, client_id: "old", status: "PENDING", created_at: "2026-01-01", operation_results: [{ op_id: eventOp, status: "APPLIED", matched: true, recorded_at: "2026-01-01" }] } as never);
  await db.queue_ops.put({ client_op_id: detailOp, client_tx_id: tx, table: "eventos_reproducao", action: "INSERT", record: detailRecord, created_at: "2026-01-01" } as never);
  await db.event_eventos.put(eventRecord as never); await db.event_eventos_reproducao.put(detailRecord as never);
  const laterId = "50000000-0000-4000-8000-000000000010";
  const laterTx = await createGesture(farm, [
    { table: "eventos", action: "INSERT", record: { id: laterId, dominio: "reproducao", animal_id: animal, occurred_at: "2026-02-01T12:00:00Z", payload: {} } },
    { table: "eventos_reproducao", action: "INSERT", record: { evento_id: laterId, tipo: "IA", macho_id: bull, payload: {} } },
  ]);
  const later = (await db.queue_ops.where("client_tx_id").equals(laterTx).toArray())[0];
  expect(later.reproduction_predecessors).toEqual([{ client_tx_id: tx, client_op_id: detailOp, event_id: event }]);
  expect(await assessReproductionPredecessors(later)).toBe("WAIT");
  remote.snapshot = { fazenda_id: farm, animal: { id: animal, fazenda_id: farm }, evento: eventRecord, detalhe: detailRecord, recibo: null };
  expect(await recoverLegacyReproductionGesture((await db.queue_gestures.get(tx))!)).toBe(true);
  expect(await assessReproductionPredecessors(later)).toBe("READY");
});

it("retargets a detail-only predecessor when a partial legacy fact becomes a command", async () => {
  const tx = "60000000-0000-4000-8000-000000000011", eventOp = "70000000-0000-4000-8000-000000000011", detailOp = "80000000-0000-4000-8000-000000000011";
  const eventRecord = { id: event, fazenda_id: farm, dominio: "reproducao", animal_id: animal, occurred_at: "2026-01-01T12:00:00Z", client_id: "old", client_op_id: eventOp, client_tx_id: tx, client_recorded_at: "2026-01-01T12:00:00Z", payload: {} };
  const detailRecord = { evento_id: event, fazenda_id: farm, tipo: "IA", macho_id: bull, client_op_id: detailOp, client_tx_id: tx, client_recorded_at: "2026-01-01T12:00:00Z", payload: {} };
  await db.queue_gestures.put({ client_tx_id: tx, fazenda_id: farm, client_id: "old", status: "PENDING", created_at: "2026-01-01", operation_results: [{ op_id: eventOp, status: "APPLIED", matched: true, recorded_at: "2026-01-01" }] } as never);
  await db.queue_ops.put({ client_op_id: detailOp, client_tx_id: tx, table: "eventos_reproducao", action: "INSERT", record: detailRecord, created_at: "2026-01-01" } as never);
  await db.event_eventos.put(eventRecord as never); await db.event_eventos_reproducao.put(detailRecord as never);
  const laterId = "50000000-0000-4000-8000-000000000011";
  const laterTx = await createGesture(farm, [
    { table: "eventos", action: "INSERT", record: { id: laterId, dominio: "reproducao", animal_id: animal, occurred_at: "2026-02-01T12:00:00Z", payload: {} } },
    { table: "eventos_reproducao", action: "INSERT", record: { evento_id: laterId, tipo: "IA", macho_id: bull, payload: {} } },
  ]);
  const later = (await db.queue_ops.where("client_tx_id").equals(laterTx).toArray())[0];
  expect(later.reproduction_predecessors?.[0].client_op_id).toBe(detailOp);
  remote.snapshot = { fazenda_id: farm, animal: { id: animal, fazenda_id: farm }, evento: eventRecord, detalhe: null, recibo: null };
  expect(await recoverLegacyReproductionGesture((await db.queue_gestures.get(tx))!)).toBe(true);
  const updated = (await db.queue_ops.get(later.client_op_id))!;
  expect(updated.reproduction_predecessors).toEqual([{ client_tx_id: tx, client_op_id: eventOp, event_id: event }]);
  expect(await assessReproductionPredecessors(updated)).toBe("WAIT");
});
