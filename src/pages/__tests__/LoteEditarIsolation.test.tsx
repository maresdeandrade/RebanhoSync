/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import "@testing-library/jest-dom";
import { act, cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ farmId: "farm-controle" }));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ activeFarmId: auth.farmId, session: { user: { id: "user" } } }),
}));
vi.mock("@/lib/offline/ops", () => ({ createGesture: vi.fn() }));

import { db } from "@/lib/offline/db";
import LoteEditar from "@/pages/LoteEditar";

describe("LoteEditar: isolamento após troca de fazenda", () => {
  afterEach(() => { cleanup(); auth.farmId = "farm-controle"; });
  it("não revela nem permite editar lote em cache de outra fazenda", async () => {
    await db.state_lotes.put({
      id: "lote-horizonte", fazenda_id: "farm-horizonte", nome: "Matrizes privadas",
      status: "ativo", pasto_id: null, touro_id: null,
    } as never);
    render(
      <MemoryRouter initialEntries={["/lotes/lote-horizonte/editar"]}>
        <Routes><Route path="/lotes/:id/editar" element={<LoteEditar />} /></Routes>
      </MemoryRouter>,
    );
    await screen.findByText("Editar lote");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
    expect(screen.queryByText("Editar Matrizes privadas")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /salvar altera/i })).not.toBeInTheDocument();
  });

  it("permite edição na fazenda correta e oculta o lote imediatamente após troca", async () => {
    auth.farmId = "farm-horizonte";
    await db.state_lotes.put({
      id: "lote-horizonte", fazenda_id: "farm-horizonte", nome: "Matrizes privadas",
      status: "ativo", pasto_id: null, touro_id: null,
    } as never);
    const view = () => (
      <MemoryRouter initialEntries={["/lotes/lote-horizonte/editar"]}>
        <Routes><Route path="/lotes/:id/editar" element={<LoteEditar />} /></Routes>
      </MemoryRouter>
    );
    const { rerender } = render(view());
    expect(await screen.findByText("Editar Matrizes privadas")).toBeInTheDocument();
    auth.farmId = "farm-controle";
    rerender(view());
    expect(screen.queryByText("Editar Matrizes privadas")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /salvar altera/i })).not.toBeInTheDocument();
  });
});
