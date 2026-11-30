/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { db } from "../db";
import { createGesture } from "../ops";
import { mapOperationForSync } from "../syncWorker";
import { recordLotPastureResults } from "../lotPastureReconciliation";

const farm = "10000000-0000-4000-8000-000000000001";
const lot = "20000000-0000-4000-8000-000000000001";
const pasture = "30000000-0000-4000-8000-000000000001";
const event = "40000000-0000-4000-8000-000000000001";
const draft = () => ({ table: "movement_lot_pasture_v1", action: "INSERT" as const, record: { event_id: event, lote_id: lot, from_pasto_id: null, to_pasto_id: pasture, occurred_at: "2026-10-01T12:00:00Z" } });
beforeEach(async () => {
  vi.stubGlobal("crypto", webcrypto);
  await db.open(); await Promise.all(db.tables.map(table => table.clear()));
  await db.state_lotes.put({ id: lot, fazenda_id: farm, nome: "Lote", status: "ativo", pasto_id: null, pasture_movement_version: "0" } as never);
  await db.state_pastos.put({ id: pasture, fazenda_id: farm, nome: "Destino" } as never);
});
afterEach(() => vi.unstubAllGlobals());

it("persiste um único comando e materializa localmente o fato e a projeção", async () => {
  const tx = await createGesture(farm, [draft()]);
  const queued = await db.queue_ops.where("client_tx_id").equals(tx).toArray();
  expect(queued).toHaveLength(1);
  expect(queued[0]).toMatchObject({ table: "movement_lot_pasture_v1", record: { event_id: event, lote_id: lot, expected_version: "0" } });
  expect(mapOperationForSync(queued[0], farm)).toEqual(queued[0].record);
  expect((await db.state_lotes.get(lot))?.pasto_id).toBe(pasture);
  expect(await db.event_eventos.get(event)).toBeDefined();
  expect(await db.event_eventos_movimentacao.get(event)).toBeDefined();
  expect(await db.state_pasto_ocupacoes.where("lote_id").equals(lot).count()).toBe(1);
});

it("não cria gesto se a versão remota ainda não foi carregada", async () => {
  await db.state_lotes.update(lot, { pasture_movement_version: undefined } as never);
  await expect(createGesture(farm, [draft()])).rejects.toThrow("LOT_PASTURE_SNAPSHOT_REQUIRED");
  expect(await db.queue_ops.count()).toBe(0);
  expect(await db.event_eventos.count()).toBe(0);
});

it("mantém a operação protegida e cria obrigação durável ao receber ACK", async () => {
  const tx = await createGesture(farm, [draft()]);
  const op = (await db.queue_ops.where("client_tx_id").equals(tx).toArray())[0];
  const identity = { fazenda_id: farm, event_id: event, client_tx_id: tx, client_op_id: op.client_op_id };
  await recordLotPastureResults((await db.queue_gestures.get(tx))!, [op], [{ op_id: op.client_op_id, status: "APPLIED", operation_identity: identity, canonical_result: { ...identity, status: "STATE_APPLIED", lote_id: lot, version_after: "1" } }]);
  db.close(); await db.open();
  expect((await db.queue_ops.get(op.client_op_id))?.sync_state).toBe("RECONCILE");
  expect(await db.sync_reconcile_obligations.get(`${farm}:lot-pasture-v1`)).toBeDefined();
  expect((await db.state_lotes.get(lot))?.pasto_id).toBe(pasture);
  expect(await db.event_eventos.get(event)).toBeDefined();
});

it("mantém a identidade após reabrir e impede nova intenção para o mesmo lote", async () => {
  const tx = await createGesture(farm, [draft()]);
  const first = (await db.queue_ops.where("client_tx_id").equals(tx).toArray())[0];
  db.close(); await db.open();
  expect((await db.queue_ops.get(first.client_op_id))?.record).toEqual(first.record);
  await expect(createGesture(farm, [draft()])).rejects.toThrow();
  expect(await db.queue_ops.count()).toBe(1);
});

it("reentrada com identidade e conteúdo iguais não duplica o gesto", async () => {
  const tx = "60000000-0000-4000-8000-000000000001", opId = "70000000-0000-4000-8000-000000000001";
  expect(await createGesture(farm, [draft()], { clientTxId: tx, clientOpIds: [opId] })).toBe(tx);
  expect(await createGesture(farm, [draft()], { clientTxId: tx, clientOpIds: [opId] })).toBe(tx);
  expect(await db.queue_ops.count()).toBe(1);
  expect(await db.event_eventos.count()).toBe(1);
  await expect(createGesture(farm, [{ ...draft(), record: { ...draft().record, to_pasto_id: null } }], { clientTxId: tx, clientOpIds: [opId] })).rejects.toThrow("CLIENT_TX_ID_REUSE_CONFLICT");
});

it("não cria comando novo quando há fechamento legado pendente sem lote no payload", async () => {
  await db.state_pasto_ocupacoes.put({ id: "occupation", fazenda_id: farm, lote_id: lot, pasto_id: pasture, status: "fechada" } as never);
  await db.queue_ops.put({ client_op_id: "legacy-op", client_tx_id: "legacy-tx", table: "pasto_ocupacoes", action: "UPDATE", record: { id: "occupation", fazenda_id: farm, status: "fechada" }, sync_state: "PENDING", created_at: "2026-01-01" } as never);
  await expect(createGesture(farm, [draft()])).rejects.toThrow("LOT_PASTURE_PENDING_OR_CONFLICT");
  expect(await db.queue_ops.count()).toBe(1);
  expect(await db.event_eventos.count()).toBe(0);
});
