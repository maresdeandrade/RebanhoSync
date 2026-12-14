/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("@/lib/supabase", () => ({ supabase: { auth: { getSession: vi.fn() } } }));
import { db } from "../db";
import { createGesture, reapplyOpLocal, retryRejectedOperation, rollbackOpLocal } from "../ops";
import { mapOperationForSync } from "../syncWorker";
import { assessReproductionPredecessors } from "../reproductionCommand";

const farm = "farm", event = "event", animal = "cow";
beforeEach(async () => {
  vi.stubGlobal("crypto", webcrypto);
  await db.open();
  await Promise.all(db.tables.map(table => table.clear()));
});
afterEach(() => vi.unstubAllGlobals());

it("materializes the event pair locally and queues one atomic command", async () => {
  const tx = await createGesture(farm, [
    { table: "eventos", action: "INSERT", record: { id: event, dominio: "reproducao", animal_id: animal, occurred_at: "2026-01-01T12:00:00Z", payload: {} } },
    { table: "eventos_reproducao", action: "INSERT", record: { evento_id: event, tipo: "IA", macho_id: "bull", payload: { schema_version: 1 } } },
  ]);
  const queued = await db.queue_ops.where("client_tx_id").equals(tx).toArray();
  expect(queued).toHaveLength(1);
  expect(queued[0]).toMatchObject({ table: "reproduction_v1", record: { fazenda_id: farm, event: { id: event }, detail: { evento_id: event } } });
  expect(mapOperationForSync(queued[0], farm)).toEqual(queued[0].record);
  expect(() => mapOperationForSync(queued[0], "other-farm")).toThrow("REPRODUCTION_QUEUED_IDENTITY_MISMATCH");
  expect(await db.event_eventos.get(event)).toBeDefined();
  expect(await db.event_eventos_reproducao.get(event)).toBeDefined();
});

it("preserva alterações posteriores da matriz se a projeção do parto for rejeitada", async () => {
  await db.state_animais.put({ id: animal, fazenda_id: farm, status: "ativo", revision: 1, nome: "antes", payload: {} } as never);
  const tx = await createGesture(farm, [
    { table: "eventos", action: "INSERT", record: { id: event, dominio: "reproducao", animal_id: animal, occurred_at: "2026-01-01T12:00:00Z", payload: {} } },
    { table: "eventos_reproducao", action: "INSERT", record: { evento_id: event, tipo: "parto", payload: { numero_crias: 1, resultados_crias: ["natimorto"] } } },
    { table: "animais", action: "UPDATE", record: { id: animal, payload: { projection: "parida" } } },
  ]);
  const projection = (await db.queue_ops.where("client_tx_id").equals(tx).toArray()).find(op => op.table === "animais")!;
  await db.state_animais.update(animal, { nome: "alteração posterior", payload: { projection: "parida", nota: "posterior" } });
  await reapplyOpLocal(projection);
  expect((await db.state_animais.get(animal))?.nome).toBe("alteração posterior");
  expect((await db.state_animais.get(animal))?.payload).toMatchObject({ nota: "posterior" });
  await rollbackOpLocal(projection);
  expect((await db.state_animais.get(animal))?.nome).toBe("alteração posterior");
  expect(await db.event_eventos.get(event)).toBeDefined();
  await db.queue_ops.update(projection.client_op_id, { sync_state: "REJECTED", blocked_reason: "REPRODUCTION_PROJECTION_STALE" });
  await db.queue_gestures.update(tx, { status: "REJECTED" });
  const rejection = { client_op_id: projection.client_op_id, client_tx_id: tx, fazenda_id: farm } as never;
  await expect(retryRejectedOperation(rejection)).rejects.toThrow("REPRODUCTION_PROJECTION_CONTEXT_CHANGED");
  expect((await db.state_animais.get(animal))?.payload).toMatchObject({ nota: "posterior" });
  await db.queue_ops.update(projection.client_op_id, { blocked_reason: undefined });
  await retryRejectedOperation(rejection);
  expect((await db.state_animais.get(animal))?.nome).toBe("alteração posterior");
  expect((await db.queue_ops.get(projection.client_op_id))?.sync_state).toBe("PENDING");
});

it("includes the live calf identity in the birth command rather than sending it separately", async () => {
  const tx = await createGesture(farm, [
    { table: "eventos", action: "INSERT", record: { id: event, dominio: "reproducao", animal_id: animal, occurred_at: "2026-01-01T12:00:00Z", payload: {} } },
    { table: "eventos_reproducao", action: "INSERT", record: { evento_id: event, tipo: "parto", payload: { schema_version: 1, numero_crias: 1, resultados_crias: ["vivo"] } } },
    { table: "animais", action: "INSERT", record: { id: "calf", mae_id: animal, sexo: "F", identificacao: "C", status: "ativo", origem: "nascimento", payload: { birth_event_id: event } } },
  ]);
  const queued = await db.queue_ops.where("client_tx_id").equals(tx).toArray();
  expect(queued).toHaveLength(1);
  expect(queued[0].record.calves).toMatchObject([{ id: "calf", mae_id: animal, fazenda_id: farm }]);
  expect(await db.state_animais.get("calf")).toBeDefined();
});

it("records earlier queued commands for the same animal as durable predecessors", async () => {
  const draft = (id: string) => [
    { table: "eventos", action: "INSERT" as const, record: { id, dominio: "reproducao", animal_id: animal, occurred_at: "2026-01-01T12:00:00Z", payload: {} } },
    { table: "eventos_reproducao", action: "INSERT" as const, record: { evento_id: id, tipo: "IA", macho_id: "bull", payload: { schema_version: 1 } } },
  ];
  const firstTx = await createGesture(farm, draft("first"));
  const first = (await db.queue_ops.where("client_tx_id").equals(firstTx).toArray())[0];
  const secondTx = await createGesture(farm, draft("second"));
  const second = (await db.queue_ops.where("client_tx_id").equals(secondTx).toArray())[0];
  db.close(); await db.open();
  expect((await db.queue_ops.get(second.client_op_id))?.reproduction_predecessors).toEqual([{ client_tx_id: firstTx, client_op_id: first.client_op_id, event_id: "first" }]);
  expect(await assessReproductionPredecessors(second)).toBe("WAIT");
  await db.queue_ops.delete(first.client_op_id);
  expect(await assessReproductionPredecessors(second)).toBe("BLOCKED");
  const identity = { fazenda_id: farm, event_id: "first", client_op_id: first.client_op_id, client_tx_id: firstTx };
  await db.queue_gestures.update(firstTx, { operation_results: [{ op_id: first.client_op_id, status: "APPLIED", matched: true, recorded_at: "2026-01-01", operation_identity: identity, canonical_result: { ...identity, status: "APPLIED" } }] });
  expect(await assessReproductionPredecessors(second)).toBe("READY");
  await db.queue_gestures.update(firstTx, { operation_results: [{ op_id: first.client_op_id, status: "REJECTED", matched: true, recorded_at: "2026-01-01" }] });
  expect(await assessReproductionPredecessors(second)).toBe("BLOCKED");
});

it("captures the exact local neonatal agenda effects for safe rejection recovery", async () => {
  const tx = await createGesture(farm, [
    { table: "eventos", action: "INSERT", record: { id: event, dominio: "reproducao", animal_id: animal, occurred_at: "2026-01-01T12:00:00Z", payload: {} } },
    { table: "eventos_reproducao", action: "INSERT", record: { evento_id: event, tipo: "parto", payload: { schema_version: 1 } } },
  ], { sanitarioAgendaV2: [{ agenda: { id: "agenda", metadata: { birth_event_id: event }, status: "programada", dedup_key: "umbigo" }, animal_id: "calf", animal_metadata: { birth_event_id: event } } as never] });
  const command = (await db.queue_ops.where("client_tx_id").equals(tx).toArray())[0];
  expect(command.reproduction_local_agendas).toHaveLength(1);
  expect(command.reproduction_local_agendas?.[0].agenda).toEqual(await db.ops_sanitario_agenda_v2.get("agenda"));
  expect(command.reproduction_local_agendas?.[0].animal).toEqual(await db.ops_sanitario_agenda_animais_v2.get(["agenda", "calf"]));
});
