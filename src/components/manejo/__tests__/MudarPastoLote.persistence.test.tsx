/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { webcrypto } from "node:crypto";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
const farm = "10000000-0000-4000-8000-000000000001", lot = "20000000-0000-4000-8000-000000000001", pasture = "30000000-0000-4000-8000-000000000001";
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ activeFarmId: "10000000-0000-4000-8000-000000000001" }) }));
vi.mock("@/utils/toast", () => ({ showSuccess: vi.fn(), showError: vi.fn() }));
import { db } from "@/lib/offline/db";
import { showSuccess } from "@/utils/toast";
import { MudarPastoLote } from "../MudarPastoLote";

beforeEach(async () => {
  vi.clearAllMocks(); vi.stubGlobal("crypto", webcrypto);
  Element.prototype.scrollIntoView = vi.fn(); Element.prototype.hasPointerCapture = vi.fn(() => false);
  Element.prototype.setPointerCapture = vi.fn(); Element.prototype.releasePointerCapture = vi.fn();
  await db.open(); await Promise.all(db.tables.map(table => table.clear()));
  await db.state_lotes.put({ id: lot, fazenda_id: farm, nome: "Lote", status: "ativo", pasto_id: null, pasture_movement_version: "0" } as never);
  await db.state_pastos.put({ id: pasture, fazenda_id: farm, nome: "Destino" } as never);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("registra um único comando especializado com projeção local", async () => {
  const user = userEvent.setup();
  render(<MudarPastoLote lote={{ id: lot, fazenda_id: farm, nome: "Lote", pasto_id: null }} open onOpenChange={vi.fn()} onSuccess={vi.fn()} />);
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
  await user.click(await screen.findByRole("option", { name: "Destino" }));
  await user.click(screen.getByRole("button", { name: "Confirmar ajuste" }));
  await waitFor(() => expect(showSuccess).toHaveBeenCalled());
  const ops = await db.queue_ops.toArray();
  expect(ops).toHaveLength(1);
  expect(ops[0].table).toBe("movement_lot_pasture_v1");
  expect((await db.state_lotes.get(lot))?.pasto_id).toBe(pasture);
});
