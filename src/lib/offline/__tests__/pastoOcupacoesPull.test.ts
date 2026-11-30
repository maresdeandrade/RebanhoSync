/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { beforeEach, expect, it, vi } from "vitest";

const remote = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], failSecondPage: false, snapshot: null as unknown, gate: null as Promise<void> | null, started: null as (() => void) | null }));
vi.mock("@/lib/supabase", () => ({ supabase: { rpc: async (_name: string, { p_farm }: { p_farm: string }) => { remote.started?.(); await remote.gate; const occupations = remote.rows.filter(row => row.fazenda_id === p_farm && row.status === "aberta"); return remote.failSecondPage ? { data: null, error: new Error("snapshot failure") } : ({ data: remote.snapshot ?? { fazenda_id: p_farm, lotes: occupations.map(row => ({ id: row.lote_id, fazenda_id: p_farm, pasto_id: row.pasto_id })), ocupacoes: occupations }, error: null }); }, from: (table: string) => ({ select: () => ({ eq: (_: string, farm: string) => {
  const rows = table === "pasto_ocupacoes" ? remote.rows.filter(row => row.fazenda_id === farm) : [];
  const query = Promise.resolve({ data: rows, error: null });
  return Object.assign(query, { order: () => ({ range: async (start: number, end: number) => remote.failSecondPage && start >= 1000 ? { data: null, error: new Error("page failure") } : { data: rows.slice(start, end + 1), error: null } }) });
} }) }) } }));
import { db } from "../db";
import { pullDataForFarm } from "../pull";

beforeEach(async () => {
  remote.rows = [];
  remote.failSecondPage = false;
  remote.snapshot = null;
  remote.gate = null; remote.started = null;
  await db.state_pasto_ocupacoes.clear();
  await db.state_lotes.clear();
  await db.queue_ops.clear();
  await db.queue_gestures.clear();
});

it("rejeita snapshot comum se outra reconciliação instalou lote durante a leitura", async () => {
  let release!: () => void; let started!: () => void;
  remote.gate = new Promise<void>(resolve => { release = resolve; });
  const waiting = new Promise<void>(resolve => { started = resolve; }); remote.started = started;
  remote.snapshot = { fazenda_id: "farm-a", lotes: [{ id: "lot-a", fazenda_id: "farm-a", pasto_id: "old", pasture_movement_version: 0 }], ocupacoes: [] };
  const pulling = pullDataForFarm("farm-a");
  await waiting;
  await db.state_lotes.put({ id: "lot-a", fazenda_id: "farm-a", pasto_id: "new", pasture_movement_version: 1 } as never);
  release();
  await expect(pulling).rejects.toThrow("LOT_PASTURE_LOCAL_SNAPSHOT_CHANGED");
  expect((await db.state_lotes.get("lot-a"))?.pasto_id).toBe("new");
});

it("não instala snapshot quando a fazenda ativa muda durante a leitura", async () => {
  let release!: () => void; let started!: () => void; let active = true;
  remote.gate = new Promise<void>(resolve => { release = resolve; });
  const waiting = new Promise<void>(resolve => { started = resolve; }); remote.started = started;
  remote.snapshot = { fazenda_id: "farm-a", lotes: [{ id: "lot-a", fazenda_id: "farm-a", pasto_id: null }], ocupacoes: [] };
  const pulling = pullDataForFarm("farm-a", ["lotes", "pasto_ocupacoes"], { mode: "merge", validateContext: () => active });
  await waiting; active = false; release();
  await expect(pulling).rejects.toThrow("PULL_CONTEXT_CHANGED");
  expect(await db.state_lotes.get("lot-a")).toBeUndefined();
});

it("não instala snapshot com ocupação aberta em pasto diferente do lote", async () => {
  remote.snapshot = { fazenda_id: "farm-a", lotes: [{ id: "lot-a", fazenda_id: "farm-a", pasto_id: "new", pasture_movement_version: 1 }], ocupacoes: [{ id: "occ", fazenda_id: "farm-a", lote_id: "lot-a", pasto_id: "old", status: "aberta" }] };
  await expect(pullDataForFarm("farm-a")).rejects.toThrow("LOT_PASTURE_SNAPSHOT_CONFLICT");
  expect(await db.state_lotes.get("lot-a")).toBeUndefined();
});

it("instala lote e ocupação da mesma leitura autoritativa apesar de mudanças entre consultas comuns", async () => {
  remote.snapshot = { fazenda_id: "farm-a", lotes: [{ id: "lot-a", fazenda_id: "farm-a", pasto_id: "new", pasture_movement_version: 1 }], ocupacoes: [{ id: "new-occupation", fazenda_id: "farm-a", lote_id: "lot-a", pasto_id: "new", status: "aberta" }] };
  remote.rows = [{ id: "old-occupation", fazenda_id: "farm-a", lote_id: "lot-a", pasto_id: "old", status: "aberta" }];
  await pullDataForFarm("farm-a");
  expect((await db.state_lotes.get("lot-a"))?.pasto_id).toBe("new");
  expect((await db.state_pasto_ocupacoes.where("lote_id").equals("lot-a").toArray()).map(x => x.id)).toEqual(["new-occupation"]);
});

it("preserva o snapshot local se a leitura autoritativa falhar", async () => {
  remote.rows = Array.from({ length: 1001 }, (_, n) => ({ id: `occ-${n}`, fazenda_id: "farm-a", lote_id: `lote-${n}`, pasto_id: "pasture-a", status: "aberta" }));
  remote.failSecondPage = true;
  await db.state_pasto_ocupacoes.put({ id: "local", fazenda_id: "farm-a", lote_id: "lot", pasto_id: "pasture", status: "aberta" } as never);
  await expect(pullDataForFarm("farm-a")).rejects.toThrow("snapshot failure");
  expect(await db.state_pasto_ocupacoes.get("local")).toBeDefined();
  expect(await db.state_pasto_ocupacoes.count()).toBe(1);
});

it("instala todas as ocupações da fazenda e preserva a outra fazenda", async () => {
  remote.rows = Array.from({ length: 1001 }, (_, n) => ({ id: `occ-${String(n).padStart(4, "0")}`, fazenda_id: "farm-a", lote_id: `lote-${n}`, pasto_id: "pasture-a", status: "aberta" }));
  remote.rows.push({ id: "other", fazenda_id: "farm-b", lote_id: "lot-b", pasto_id: "pasture-b", status: "aberta" });
  await db.state_pasto_ocupacoes.put(remote.rows[1001] as never);
  await pullDataForFarm("farm-a");
  expect(await db.state_pasto_ocupacoes.where("fazenda_id").equals("farm-a").count()).toBe(1001);
  expect(await db.state_pasto_ocupacoes.get("other")).toBeDefined();
});

it("preserva fechamento local pendente ao instalar versão remota aberta", async () => {
  const row = { id: "occupation-a", fazenda_id: "farm-a", lote_id: "lot-a", pasto_id: "pasture-a", status: "aberta" };
  remote.rows = [row];
  await db.state_pasto_ocupacoes.put({ ...row, status: "fechada" } as never);
  await db.queue_ops.put({ client_op_id: "op", client_tx_id: "tx", table: "pasto_ocupacoes", action: "UPDATE", record: { id: row.id, fazenda_id: "farm-a", status: "fechada" }, sync_state: "PENDING", created_at: "2026-01-01" } as never);
  await pullDataForFarm("farm-a");
  expect((await db.state_pasto_ocupacoes.get(row.id))?.status).toBe("fechada");
});

it.each(["replace", "merge"] as const)("não instala ocupação conflitante com entrada pendente em %s", async (mode) => {
  remote.rows = [{ id: "remote-old", fazenda_id: "farm-a", lote_id: "lot-a", pasto_id: "old", status: "aberta" }];
  await db.state_pasto_ocupacoes.put({ id: "local-new", fazenda_id: "farm-a", lote_id: "lot-a", pasto_id: "new", status: "aberta" } as never);
  await db.queue_ops.put({ client_op_id: "op", client_tx_id: "tx", table: "pasto_ocupacoes", action: "INSERT", record: { id: "local-new", fazenda_id: "farm-a", lote_id: "lot-a", pasto_id: "new", status: "aberta" }, sync_state: "PENDING", created_at: "2026-01-01" } as never);
  await expect(pullDataForFarm("farm-a", undefined, { mode })).rejects.toThrow("PASTO_OCUPACAO_PENDING_CONFLICT");
  expect(await db.state_pasto_ocupacoes.get("local-new")).toBeDefined();
  expect(await db.state_pasto_ocupacoes.get("remote-old")).toBeUndefined();
});
