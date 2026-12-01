/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import "@testing-library/jest-dom";
import { act, cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ farmId: "farm-controle" }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ activeFarmId: auth.farmId }) }));
vi.mock("@/lib/offline/ops", () => ({ createGesture: vi.fn() }));
import { db } from "@/lib/offline/db";
import PastoEditar from "@/pages/PastoEditar";

describe("PastoEditar: isolamento por fazenda", () => {
  afterEach(() => { cleanup(); auth.farmId = "farm-controle"; });
  const view = () => <MemoryRouter initialEntries={["/pastos/pasto-horizonte/editar"]}><Routes><Route path="/pastos/:id/editar" element={<PastoEditar />} /></Routes></MemoryRouter>;
  it("não revela pasto de outra fazenda", async () => {
    await db.state_pastos.put({ id: "pasto-horizonte", fazenda_id: "farm-horizonte", nome: "Pasto privado", area_ha: 25 } as never);
    render(view());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
    expect(screen.queryByDisplayValue("Pasto privado")).not.toBeInTheDocument();
  });
  it("oculta imediatamente o pasto ao trocar a fazenda", async () => {
    auth.farmId = "farm-horizonte";
    await db.state_pastos.put({ id: "pasto-horizonte", fazenda_id: "farm-horizonte", nome: "Pasto privado", area_ha: 25 } as never);
    const { rerender } = render(view());
    expect(await screen.findByDisplayValue("Pasto privado")).toBeInTheDocument();
    auth.farmId = "farm-controle";
    rerender(view());
    expect(screen.queryByDisplayValue("Pasto privado")).not.toBeInTheDocument();
  });
});
