/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import "@testing-library/jest-dom";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ activeFarmId: "farm" }) }));
import { db } from "@/lib/offline/db";
import { MudarPastoLote } from "../MudarPastoLote";

beforeEach(async () => {
  Element.prototype.scrollIntoView = vi.fn(); Element.prototype.hasPointerCapture = vi.fn(() => false);
  Element.prototype.setPointerCapture = vi.fn(); Element.prototype.releasePointerCapture = vi.fn();
  await db.open(); await db.state_pastos.clear(); await db.state_animais.clear();
  await db.state_pastos.put({ id: "pasto", fazenda_id: "farm", nome: "Destino", capacidade_ua: 1 } as never);
  await db.state_animais.bulkPut([1, 2].map(n => ({ id: String(n), fazenda_id: "farm", lote_id: "lote", status: "ativo" } as never)));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
it("não conclui capacidade a partir da contagem de cabeças", async () => {
  const user = userEvent.setup();
  render(<MudarPastoLote lote={{ id: "lote", fazenda_id: "farm", nome: "Lote" }} open onOpenChange={vi.fn()} onSuccess={vi.fn()} />);
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
  await user.click(await screen.findByRole("option", { name: /Destino/ }));
  expect(await screen.findByText("2 animal(is)")).toBeInTheDocument();
  expect(screen.getByText("Capacidade 1 UA")).toBeInTheDocument();
  expect(screen.queryByText("Acima da capacidade")).not.toBeInTheDocument();
  expect(screen.queryByText("Dentro da capacidade")).not.toBeInTheDocument();
});
