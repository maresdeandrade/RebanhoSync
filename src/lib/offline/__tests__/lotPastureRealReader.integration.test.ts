/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { webcrypto } from "node:crypto";
import { beforeAll, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient(process.env.J10_TEST_API ?? "http://127.0.0.1:1", process.env.J10_TEST_ANON ?? "unused-test-key", { global: { headers: { Authorization: `Bearer ${process.env.J10_TEST_TOKEN ?? ""}` } }, auth: { persistSession: false, autoRefreshToken: false } });
  Object.assign(client.auth, { getSession: vi.fn(async () => ({ data: { session: { access_token: process.env.J10_TEST_TOKEN, expires_at: 9999999999, user: { id: process.env.J10_TEST_USER } } }, error: null })) });
  return { supabase: client };
});
import { db } from "../db";
import { pullDataForFarm } from "../pull";
import { establishLocalOwnership } from "../ownership";
import { runInitialOfflinePullForActiveFarmOnce, startSyncWorker, stopSyncWorker } from "../syncWorker";
import { supabase } from "@/lib/supabase";

const configured = process.env.J10_DISPOSABLE === "1" && /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.J10_TEST_API ?? "");
beforeAll(() => { if (configured) vi.stubGlobal("crypto", webcrypto); });
it.skipIf(!configured)("outro dispositivo instala lote, ocupação e fato pelo pull HTTP real", async () => {
  const farm = process.env.J10_TEST_FARM!, lot = process.env.J10_TEST_LOT!, pasture = process.env.J10_TEST_PASTURE!;
  await pullDataForFarm(farm, ["lotes", "pasto_ocupacoes", "eventos", "eventos_movimentacao"], { mode: "merge" });
  expect((await db.state_lotes.get(lot))?.pasto_id).toBe(pasture);
  expect((await db.state_pasto_ocupacoes.where("lote_id").equals(lot).toArray()).filter(row => row.status === "aberta")).toHaveLength(1);
  const facts = (await db.event_eventos.where("lote_id").equals(lot).toArray()).filter(row => row.dominio === "movimentacao");
  expect(facts.length).toBeGreaterThan(0);
  expect(await db.event_eventos_movimentacao.get(facts[0].id)).toBeDefined();
});

it.skipIf(!configured)("reconexão atualiza automaticamente movimento de outro cliente pela RPC e banco reais", async () => {
  const farm = process.env.J10_TEST_FARM!, lot = process.env.J10_TEST_LOT!, pasture = process.env.J10_TEST_PASTURE!;
  localStorage.setItem("gestao_agro_active_fazenda_id", farm);
  await establishLocalOwnership({ user: { id: process.env.J10_TEST_USER! } } as never);
  await runInitialOfflinePullForActiveFarmOnce();
  startSyncWorker();
  try {
    const local = await db.state_lotes.get(lot) as { pasto_id: string; pasture_movement_version: string | number };
    expect(local.pasto_id).toBe(pasture);
    const event = crypto.randomUUID();
    const command = { fazenda_id: farm, lote_id: lot, from_pasto_id: pasture, to_pasto_id: null, expected_version: String(local.pasture_movement_version), event_id: event, client_op_id: crypto.randomUUID(), client_tx_id: crypto.randomUUID(), occurred_at: "2026-10-02T12:00:00Z" };
    const { data, error } = await supabase.rpc("apply_lot_pasture_movement_v1", { p_command: command });
    expect(error).toBeNull(); expect(data.status).toBe("STATE_APPLIED");
    expect((await db.state_lotes.get(lot))?.pasto_id).toBe(pasture);
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(async () => expect((await db.state_lotes.get(lot))?.pasto_id).toBeNull(), { timeout: 15000 });
    expect(await db.event_eventos.get(event)).toBeDefined();
    expect((await db.state_pasto_ocupacoes.where("lote_id").equals(lot).toArray()).filter(row => row.status === "aberta")).toHaveLength(0);
  } finally { stopSyncWorker(); }
}, 30000);
