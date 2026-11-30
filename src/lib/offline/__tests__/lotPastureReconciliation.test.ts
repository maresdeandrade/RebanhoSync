/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { webcrypto } from "node:crypto";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
const remote = vi.hoisted(() => ({ data: null as unknown, error: null as unknown }));
vi.mock("@/lib/supabase", () => ({ supabase: { rpc: vi.fn(async () => ({ data: remote.data, error: remote.error })), auth: { getSession: vi.fn(async () => ({ data: { session: { access_token: "test", expires_at: 9999999999, user: { id: "owner" } } }, error: null })) } } }));
import { db } from "../db";
import { createGesture } from "../ops";
import { recordLotPastureResults, reconcileLotPastureForFarm } from "../lotPastureReconciliation";
import { establishLocalOwnership } from "../ownership";
import { processGesture } from "../syncWorker";
import { supabase } from "@/lib/supabase";

const farm = "10000000-0000-4000-8000-000000000001", lot = "20000000-0000-4000-8000-000000000001", pasture = "30000000-0000-4000-8000-000000000001", event = "40000000-0000-4000-8000-000000000001";
beforeEach(async () => {
  vi.stubGlobal("crypto", webcrypto); remote.data = null; remote.error = null;
  await db.open(); await Promise.all(db.tables.map(table => table.clear()));
  localStorage.clear(); localStorage.setItem("gestao_agro_active_fazenda_id", farm);
  await establishLocalOwnership({ user: { id: "owner" } } as never);
  await db.state_lotes.put({ id: lot, fazenda_id: farm, nome: "Lote", status: "ativo", pasto_id: null, pasture_movement_version: "0" } as never);
  await db.state_pastos.put({ id: pasture, fazenda_id: farm, nome: "Pasto" } as never);
});
afterEach(() => vi.unstubAllGlobals());

async function acknowledged() {
  const tx = await createGesture(farm, [{ table: "movement_lot_pasture_v1", action: "INSERT", record: { event_id: event, lote_id: lot, from_pasto_id: null, to_pasto_id: pasture, occurred_at: "2026-10-01T12:00:00Z" } }]);
  const op = (await db.queue_ops.where("client_tx_id").equals(tx).toArray())[0];
  const identity = { fazenda_id: farm, event_id: event, client_tx_id: tx, client_op_id: op.client_op_id };
  const receipt = { ...identity, status: "STATE_APPLIED", lote_id: lot, version_after: "1" };
  await recordLotPastureResults((await db.queue_gestures.get(tx))!, [op], [{ op_id: op.client_op_id, status: "APPLIED", operation_identity: identity, canonical_result: receipt }]);
  const { domain: _domain, command: _command, ...command } = op.record;
  remote.data = { fazenda_id: farm, lote: { id: lot, fazenda_id: farm, nome: "Lote", status: "ativo", pasto_id: pasture, pasture_movement_version: 1 }, ocupacoes: [{ id: "remote-occupation", fazenda_id: farm, lote_id: lot, pasto_id: pasture, status: "aberta" }], evento: { id: event, fazenda_id: farm, dominio: "movimentacao", lote_id: lot }, detalhe: { evento_id: event, fazenda_id: farm, from_lote_id: lot, to_lote_id: lot, from_pasto_id: null, to_pasto_id: pasture }, recibo: { ...identity, command, receipt } };
  return { tx, op };
}

it("instala lote, ocupação e fatos autoritativos antes de concluir o ACK", async () => {
  const { tx, op } = await acknowledged();
  await reconcileLotPastureForFarm(farm);
  expect(await db.queue_ops.get(op.client_op_id)).toBeUndefined();
  expect(await db.sync_reconcile_obligations.get(`${farm}:lot-pasture-v1`)).toBeUndefined();
  expect((await db.state_lotes.get(lot))?.pasto_id).toBe(pasture);
  expect((await db.state_pasto_ocupacoes.where("lote_id").equals(lot).toArray()).map(row => row.id)).toEqual(["remote-occupation"]);
  expect(await db.event_eventos.get(event)).toBeDefined();
  expect((await db.queue_gestures.get(tx))?.status).toBe("DONE");
});

it("preserva ACK e fatos locais quando o snapshot remoto falha", async () => {
  const { op } = await acknowledged();
  remote.error = new Error("offline");
  await expect(reconcileLotPastureForFarm(farm)).rejects.toThrow("offline");
  expect((await db.queue_ops.get(op.client_op_id))?.sync_state).toBe("RECONCILE");
  expect(await db.sync_reconcile_obligations.get(`${farm}:lot-pasture-v1`)).toBeDefined();
  expect(await db.event_eventos.get(event)).toBeDefined();
});

it("preserva operação e fato local diante de resposta terminal sem identidade do contrato", async () => {
  const { tx, op } = await acknowledged();
  await db.queue_ops.update(op.client_op_id, { sync_state: "PENDING", movement_result: undefined });
  await db.sync_reconcile_obligations.delete(`${farm}:lot-pasture-v1`);
  await expect(recordLotPastureResults((await db.queue_gestures.get(tx))!, [op], [{ op_id: op.client_op_id, status: "REJECTED", reason_code: "UNSUPPORTED_OPERATION" }])).rejects.toThrow("LOT_PASTURE_RECEIPT_IDENTITY_MISMATCH");
  expect((await db.queue_ops.get(op.client_op_id))?.sync_state).toBe("PENDING");
  expect(await db.event_eventos.get(event)).toBeDefined();
  expect(await db.event_eventos_movimentacao.get(event)).toBeDefined();
});

it("recupera ACK durável após fechar e reabrir o banco local", async () => {
  const { tx, op } = await acknowledged();
  db.close(); await db.open();
  expect((await db.queue_ops.get(op.client_op_id))?.sync_state).toBe("RECONCILE");
  await reconcileLotPastureForFarm(farm);
  expect((await db.queue_gestures.get(tx))?.status).toBe("DONE");
  expect(await db.sync_reconcile_obligations.get(`${farm}:lot-pasture-v1`)).toBeUndefined();
});

it("reverte instalação local incompleta e permite nova tentativa", async () => {
  const { tx, op } = await acknowledged();
  const put = vi.spyOn(db.state_pasto_ocupacoes, "bulkPut").mockRejectedValueOnce(new Error("injected installation failure"));
  await expect(reconcileLotPastureForFarm(farm)).rejects.toThrow("injected installation failure");
  put.mockRestore();
  expect((await db.queue_ops.get(op.client_op_id))?.sync_state).toBe("RECONCILE");
  expect(await db.sync_reconcile_obligations.get(`${farm}:lot-pasture-v1`)).toBeDefined();
  await reconcileLotPastureForFarm(farm);
  expect((await db.queue_gestures.get(tx))?.status).toBe("DONE");
});

it("mantém ACK protegido quando versão remota não cabe com segurança em número", async () => {
  const { op } = await acknowledged();
  const snapshot = remote.data as { lote: { pasture_movement_version: number } };
  snapshot.lote.pasture_movement_version = Number.MAX_SAFE_INTEGER + 1;
  await expect(reconcileLotPastureForFarm(farm)).rejects.toThrow("LOT_PASTURE_VERSION_UNSAFE");
  expect((await db.queue_ops.get(op.client_op_id))?.sync_state).toBe("RECONCILE");
  expect(await db.event_eventos.get(event)).toBeDefined();
});

it("não sobrescreve edição cadastral instalada após captura do snapshot", async () => {
  const { op } = await acknowledged();
  let release!: () => void;
  let started!: () => void;
  const waiting = new Promise<void>(resolve => { started = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  vi.mocked(supabase.rpc).mockImplementationOnce(async () => { started(); await gate; return { data: remote.data, error: null } as never; });
  const reconciliation = reconcileLotPastureForFarm(farm);
  await waiting;
  await db.state_lotes.update(lot, { nome: "Nome posterior", pasture_movement_version: 1 } as never);
  release();
  await expect(reconciliation).rejects.toThrow("LOT_PASTURE_LOCAL_SNAPSHOT_CHANGED");
  expect((await db.state_lotes.get(lot))?.nome).toBe("Nome posterior");
  expect((await db.queue_ops.get(op.client_op_id))?.sync_state).toBe("RECONCILE");
});

it("reconcilia rejeição sem fabricar ocupação ausente no estado remoto", async () => {
  const { tx, op } = await acknowledged();
  const result = { op_id: op.client_op_id, status: "REJECTED", reason_code: "LOT_PASTURE_FORBIDDEN", operation_identity: { fazenda_id: farm, event_id: event, client_tx_id: tx, client_op_id: op.client_op_id } };
  await db.queue_ops.update(op.client_op_id, { movement_result: result } as never);
  remote.data = { fazenda_id: farm, lote: { id: lot, fazenda_id: farm, nome: "Lote", status: "ativo", pasto_id: pasture, pasture_movement_version: 0 }, ocupacoes: [], evento: null, detalhe: null, recibo: null };
  await reconcileLotPastureForFarm(farm);
  expect(await db.state_pasto_ocupacoes.where("lote_id").equals(lot).count()).toBe(0);
  expect(await db.queue_ops.get(op.client_op_id)).toBeUndefined();
  expect((await db.queue_gestures.get(tx))?.status).toBe("REJECTED");
});

it("não conclui ACK quando uma intenção posterior protege o mesmo lote", async () => {
  const { op } = await acknowledged();
  await db.queue_ops.put({ client_op_id: "newer", client_tx_id: "newer-tx", table: "lotes", action: "UPDATE", record: { id: lot, fazenda_id: farm, nome: "Novo" }, sync_state: "PENDING", created_at: "2026-10-02" } as never);
  await expect(reconcileLotPastureForFarm(farm)).rejects.toThrow("LOT_PASTURE_NEWER_INTENT_PENDING");
  expect((await db.queue_ops.get(op.client_op_id))?.sync_state).toBe("RECONCILE");
  expect(await db.event_eventos.get(event)).toBeDefined();
});

it("protege ocupação histórica com UPDATE pendente contendo apenas ID", async () => {
  const { op } = await acknowledged();
  await db.state_pasto_ocupacoes.put({ id: "historical", fazenda_id: farm, lote_id: lot, pasto_id: pasture, status: "fechada" } as never);
  await db.queue_ops.put({ client_op_id: "partial", client_tx_id: "partial-tx", table: "pasto_ocupacoes", action: "UPDATE", record: { id: "historical", fazenda_id: farm }, sync_state: "PENDING", created_at: "2026-10-02" } as never);
  await expect(reconcileLotPastureForFarm(farm)).rejects.toThrow("LOT_PASTURE_NEWER_INTENT_PENDING");
  expect(await db.state_pasto_ocupacoes.get("historical")).toBeDefined();
  expect((await db.queue_ops.get(op.client_op_id))?.sync_state).toBe("RECONCILE");
});


it("worker transporta, registra o ACK e conclui somente após snapshot", async () => {
  const { tx, op } = await acknowledged();
  await db.queue_ops.update(op.client_op_id, { sync_state: "PENDING", movement_result: undefined });
  await db.sync_reconcile_obligations.delete(`${farm}:lot-pasture-v1`);
  await db.queue_gestures.update(tx, { status: "PENDING", operation_results: [] });
  const identity = { fazenda_id: farm, event_id: event, client_tx_id: tx, client_op_id: op.client_op_id };
  const receipt = { ...identity, status: "STATE_APPLIED", lote_id: lot, version_after: "1" };
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ results: [{ op_id: op.client_op_id, status: "APPLIED", operation_identity: identity, canonical_result: receipt }] }), { status: 200 })));
  await processGesture((await db.queue_gestures.get(tx))!);
  expect(await db.queue_ops.get(op.client_op_id)).toBeUndefined();
  expect((await db.queue_gestures.get(tx))?.status).toBe("DONE");
  expect(await db.event_eventos.get(event)).toBeDefined();
  expect((await db.state_pasto_ocupacoes.where("lote_id").equals(lot).toArray()).map(row => row.id)).toEqual(["remote-occupation"]);
});

it("ACK perdido mantém a identidade e o replay instala o resultado confirmado", async () => {
  const { tx, op } = await acknowledged();
  await db.queue_ops.update(op.client_op_id, { sync_state: "PENDING", movement_result: undefined });
  await db.sync_reconcile_obligations.delete(`${farm}:lot-pasture-v1`);
  await db.queue_gestures.update(tx, { status: "PENDING", operation_results: [] });
  const identity = { fazenda_id: farm, event_id: event, client_tx_id: tx, client_op_id: op.client_op_id };
  const receipt = { ...identity, status: "STATE_APPLIED", lote_id: lot, version_after: "1", replayed: true };
  const send = vi.fn().mockRejectedValueOnce(new Error("network unavailable")).mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ op_id: op.client_op_id, status: "APPLIED", operation_identity: identity, canonical_result: receipt }] }), { status: 200 }));
  vi.stubGlobal("fetch", send);
  await processGesture((await db.queue_gestures.get(tx))!);
  expect((await db.queue_ops.get(op.client_op_id))?.record).toEqual(op.record);
  expect(await db.event_eventos.get(event)).toBeDefined();
  await db.queue_ops.update(op.client_op_id, { next_attempt_at: undefined });
  await db.queue_gestures.update(tx, { status: "PENDING", next_attempt_at: undefined });
  await processGesture((await db.queue_gestures.get(tx))!);
  expect(send).toHaveBeenCalledTimes(2);
  expect(await db.queue_ops.get(op.client_op_id)).toBeUndefined();
  expect((await db.queue_gestures.get(tx))?.status).toBe("DONE");
});
