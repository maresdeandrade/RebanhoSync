/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { webcrypto } from "node:crypto";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const farm = "10000000-0000-4000-8000-000000000001";
const destination = "20000000-0000-4000-8000-000000000001";
const animalId = "30000000-0000-4000-8000-000000000001";
const auth = vi.hoisted(() => ({ activeFarmId: "10000000-0000-4000-8000-000000000001" }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => auth }));
vi.mock("@/lib/sanitario/compliance/regulatoryReadModel", () => ({ loadRegulatorySurfaceSource: vi.fn(async () => null), buildRegulatoryOperationalReadModel: vi.fn(() => ({ flows: { movementInternal: { blockers: [] } } })) }));
vi.mock("@/utils/toast", () => ({ showSuccess: vi.fn(), showError: vi.fn() }));
import { db } from "@/lib/offline/db";
import { showError } from "@/utils/toast";
import { MoverAnimalLote } from "../MoverAnimalLote";

beforeEach(async () => {
  vi.clearAllMocks();
  auth.activeFarmId = farm;
  vi.stubGlobal("crypto", webcrypto);
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  await db.open(); await Promise.all(db.tables.map((table) => table.clear()));
  await db.state_lotes.put({ id: destination, fazenda_id: farm, nome: "Destino", status: "ativo" } as never);
  await db.state_animais.put({ id: animalId, fazenda_id: farm, identificacao: "TESTE", status: "ativo", sexo: "F", lote_id: null, movement_version: "0", movement_head_event_id: null } as never);
});

it("não registra ao trocar de fazenda com o diálogo aberto", async () => {
  const user = userEvent.setup();
  const props = { animal: { id: animalId, fazenda_id: farm, identificacao: "TESTE", lote_id: null }, open: true, onOpenChange: vi.fn(), onSuccess: vi.fn() };
  const view = render(<MoverAnimalLote {...props} />);
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
  await user.click(await screen.findByRole("option", { name: "Destino" }));
  auth.activeFarmId = "other-farm";
  view.rerender(<MoverAnimalLote {...props} />);
  await user.click(screen.getByRole("button", { name: "Confirmar movimentacao" }));
  await waitFor(() => expect(showError).toHaveBeenCalled());
  expect(await db.queue_ops.count()).toBe(0);
  expect(await db.event_eventos.count()).toBe(0);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each(["destino inativo", "destino excluído", "outra fazenda", "animal inativo", "animal excluído", "já no destino"]) ("não registra movimento com %s após a seleção", async (scenario) => {
  const user = userEvent.setup();
  render(<MoverAnimalLote animal={{ id: animalId, fazenda_id: farm, identificacao: "TESTE", lote_id: null }} open onOpenChange={vi.fn()} onSuccess={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole("combobox")).toBeTruthy());
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
  await user.click(await screen.findByRole("option", { name: "Destino" }));
  await act(async () => {
    if (scenario === "destino inativo") await db.state_lotes.update(destination, { status: "inativo" });
    if (scenario === "destino excluído") await db.state_lotes.update(destination, { deleted_at: "2026-01-01" });
    if (scenario === "outra fazenda") await db.state_lotes.update(destination, { fazenda_id: "other-farm" });
    if (scenario === "animal inativo") await db.state_animais.update(animalId, { status: "morto" });
    if (scenario === "animal excluído") await db.state_animais.update(animalId, { deleted_at: "2026-01-01" });
    if (scenario === "já no destino") await db.state_animais.update(animalId, { lote_id: destination });
  });
  await user.click(screen.getByRole("button", { name: "Confirmar movimentacao" }));
  await waitFor(() => expect(showError).toHaveBeenCalled());
  expect((await db.state_animais.get(animalId))?.lote_id).toBe(scenario === "já no destino" ? destination : null);
  expect(await db.queue_ops.count()).toBe(0);
  expect(await db.event_eventos.count()).toBe(0);
});
