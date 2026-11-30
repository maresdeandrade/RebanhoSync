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
import { createGesture } from "../ops";
import { establishLocalOwnership } from "../ownership";
import { processGesture } from "../syncWorker";
import { supabase } from "@/lib/supabase";

const configured = process.env.J10_DISPOSABLE === "1" && /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.J10_TEST_API ?? "");
beforeAll(() => { if (configured) vi.stubGlobal("crypto", webcrypto); });

it.skipIf(!configured)("sincroniza o comando e instala snapshot real após ACK", async () => {
  const farm = process.env.J10_TEST_FARM!, lot = process.env.J10_TEST_LOT!, pasture = process.env.J10_TEST_PASTURE!;
  await db.open(); await Promise.all(db.tables.map(table => table.clear()));
  localStorage.clear(); localStorage.setItem("gestao_agro_active_fazenda_id", farm);
  await establishLocalOwnership({ user: { id: process.env.J10_TEST_USER! } } as never);
  const { data: lotRecord, error: lotError } = await supabase.from("lotes").select("*").eq("id", lot).single();
  const { data: pastureRecord, error: pastureError } = await supabase.from("pastos").select("*").eq("id", pasture).single();
  expect(lotError).toBeNull(); expect(pastureError).toBeNull();
  await db.state_lotes.put(lotRecord as never); await db.state_pastos.put(pastureRecord as never);
  const event = crypto.randomUUID();
  const tx = await createGesture(farm, [{ table: "movement_lot_pasture_v1", action: "INSERT", record: { event_id: event, lote_id: lot, from_pasto_id: null, to_pasto_id: pasture, occurred_at: "2026-10-01T12:00:00Z" } }]);
  const op = (await db.queue_ops.where("client_tx_id").equals(tx).toArray())[0];
  await processGesture((await db.queue_gestures.get(tx))!);
  expect((await db.queue_gestures.get(tx))?.status).toBe("DONE");
  expect(await db.queue_ops.get(op.client_op_id)).toBeUndefined();
  expect(await db.sync_reconcile_obligations.get(`${farm}:lot-pasture-v1`)).toBeUndefined();
  expect((await db.state_lotes.get(lot))?.pasto_id).toBe(pasture);
  expect(await db.event_eventos.get(event)).toBeDefined();
  expect(await db.event_eventos_movimentacao.get(event)).toBeDefined();
  expect((await db.state_pasto_ocupacoes.where("lote_id").equals(lot).toArray()).filter(row => row.status === "aberta")).toHaveLength(1);
});

it.skipIf(!configured)("reenvia a mesma identidade após commit remoto com ACK perdido", async () => {
  const farm = process.env.J10_TEST_FARM!, pasture = process.env.J10_TEST_PASTURE!, lot = crypto.randomUUID();
  const { error } = await supabase.from("lotes").insert({ id: lot, fazenda_id: farm, nome: "ACK loss fixture" });
  expect(error).toBeNull();
  const { data: lotRecord, error: readError } = await supabase.from("lotes").select("*").eq("id", lot).single();
  expect(readError).toBeNull(); await db.state_lotes.put(lotRecord as never);
  const event = crypto.randomUUID();
  const tx = await createGesture(farm, [{ table: "movement_lot_pasture_v1", action: "INSERT", record: { event_id: event, lote_id: lot, from_pasto_id: null, to_pasto_id: pasture, occurred_at: "2026-10-01T12:00:00Z" } }]);
  const op = (await db.queue_ops.where("client_tx_id").equals(tx).toArray())[0];
  const originalFetch = globalThis.fetch;
  let discarded = false;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await originalFetch(input, init);
    if (!discarded && String(input).includes("/functions/v1/sync-batch")) { discarded = true; throw new TypeError("Failed to fetch"); }
    return response;
  });
  try {
    await processGesture((await db.queue_gestures.get(tx))!);
    expect(discarded).toBe(true);
    expect((await db.queue_ops.get(op.client_op_id))?.record).toEqual(op.record);
    const { data: committed, error: readError } = await supabase.from("eventos").select("id").eq("id", event);
    expect(readError).toBeNull(); expect(committed).toHaveLength(1);
    await db.queue_ops.update(op.client_op_id, { next_attempt_at: undefined });
    await db.queue_gestures.update(tx, { status: "PENDING", next_attempt_at: undefined });
    await processGesture((await db.queue_gestures.get(tx))!);
    expect((await db.queue_gestures.get(tx))?.status).toBe("DONE");
    expect(await db.queue_ops.get(op.client_op_id)).toBeUndefined();
    const { data: replayed, error: replayError } = await supabase.from("eventos").select("id").eq("id", event);
    expect(replayError).toBeNull(); expect(replayed).toHaveLength(1);
  } finally { vi.stubGlobal("fetch", originalFetch); }
});
