/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { webcrypto } from "node:crypto";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const farm = "10000000-0000-4000-8000-000000000001";
const destination = "20000000-0000-4000-8000-000000000001";
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ activeFarmId: "10000000-0000-4000-8000-000000000001" }) }));
vi.mock("@/lib/sanitario/compliance/regulatoryReadModel", () => ({ loadRegulatorySurfaceSource: vi.fn(async () => null), buildRegulatoryOperationalReadModel: vi.fn(() => ({ flows: { movementInternal: { blockers: [] } } })) }));
vi.mock("@/utils/toast", () => ({ showSuccess: vi.fn(), showError: vi.fn() }));

import { db } from "@/lib/offline/db";
import type { Animal, Lote } from "@/lib/offline/types";
import { showError, showSuccess } from "@/utils/toast";
import { AdicionarAnimaisLote } from "../AdicionarAnimaisLote";

describe("inclusão coletiva com writer local real", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubGlobal("crypto", webcrypto);
    await db.open();
    await Promise.all(db.tables.map((table) => table.clear()));
    await db.state_lotes.put({ id: destination, fazenda_id: farm, nome: "Destino", status: "ativo" } as Lote);
    await db.state_animais.bulkPut([1, 2, 3].map((n) => ({
      id: `30000000-0000-4000-8000-00000000000${n}`, fazenda_id: farm,
      identificacao: `J08-${n}`, status: "ativo", sexo: "F", lote_id: null,
      movement_version: "0", movement_head_event_id: null,
    } as Animal)));
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("enfileira e projeta somente os dois animais ainda elegíveis", async () => {
    const user = userEvent.setup();
    render(<AdicionarAnimaisLote lote={{ id: destination, fazenda_id: farm, nome: "Destino" }} open onOpenChange={vi.fn()} onSuccess={vi.fn()} />);
    for (const checkbox of await screen.findAllByRole("checkbox")) await user.click(checkbox);
    await act(async () => { await db.state_animais.update("30000000-0000-4000-8000-000000000003", { status: "morto" }); });
    await user.click(screen.getByRole("button", { name: "Adicionar 3" }));
    await waitFor(() => expect(showSuccess).toHaveBeenCalledWith(expect.stringContaining("1 animal(is) não elegível(is)")));
    expect(await db.queue_ops.count()).toBe(2);
    expect(await db.event_eventos.count()).toBe(2);
    expect(await db.event_eventos_movimentacao.count()).toBe(2);
    expect((await db.state_animais.get("30000000-0000-4000-8000-000000000001"))?.lote_id).toBe(destination);
    expect((await db.state_animais.get("30000000-0000-4000-8000-000000000002"))?.lote_id).toBe(destination);
    expect((await db.state_animais.get("30000000-0000-4000-8000-000000000003"))?.lote_id).toBeNull();
  });

  it.each(["animal", "destino"])("não grava gesto se %s muda entre releitura e transação", async (changed) => {
    const id = "30000000-0000-4000-8000-000000000001";
    await db.event_eventos.put({ id: "fato-confirmado", fazenda_id: farm, animal_id: id, dominio: "sanitario", occurred_at: "2026-01-01T00:00:00.000Z" } as never);
    const original = db.state_animais.bulkGet.bind(db.state_animais);
    const spy = vi.spyOn(db.state_animais, "bulkGet").mockImplementationOnce(async (keys) => {
      const snapshot = await original(keys);
      if (changed === "animal") await db.state_animais.update(id, { status: "morto" });
      else await db.state_lotes.update(destination, { status: "inativo" });
      return snapshot;
    });
    const user = userEvent.setup();
    render(<AdicionarAnimaisLote lote={{ id: destination, fazenda_id: farm, nome: "Destino" }} open onOpenChange={vi.fn()} onSuccess={vi.fn()} />);
    const label = (await screen.findByText("J08-1")).closest("label");
    if (!label) throw new Error("Animal não encontrado");
    await user.click(label.querySelector('[role="checkbox"]')!);
    await user.click(screen.getByRole("button", { name: "Adicionar 1" }));
    await waitFor(() => expect(showError).toHaveBeenCalledWith("A elegibilidade mudou. Revise a seleção e tente novamente."));
    expect(await db.queue_ops.count()).toBe(0);
    expect(await db.queue_gestures.count()).toBe(0);
    expect(await db.event_eventos.count()).toBe(1);
    expect(await db.event_eventos.get("fato-confirmado")).toBeTruthy();
    expect((await db.state_animais.get(id))?.lote_id).toBeNull();
    expect(showSuccess).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
