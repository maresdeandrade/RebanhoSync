/** @vitest-environment jsdom */
import "@testing-library/jest-dom";
import "fake-indexeddb/auto";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { db } from "@/lib/offline/db";
import type { Lote, Pasto } from "@/lib/offline/types";
const auth = vi.hoisted(() => ({ farm: "A" }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ activeFarmId: auth.farm }) }));
vi.mock("@/features/occupancy/useOccupancyData", () => ({ useOccupancyData: () => ({ observedLotPerformanceById: new Map() }) }));
import Pastos from "@/pages/Pastos";
import Lotes from "@/pages/Lotes";

afterEach(async () => { cleanup(); await db.state_pastos.clear(); await db.state_lotes.clear(); await db.state_animais.clear(); auth.farm = "A"; });
describe("troca de fazenda na lista de pastos", () => {
  it("não exibe dados antigos enquanto carrega a nova fazenda", async () => {
    await db.state_pastos.bulkPut([
      { id: "pasto-a", fazenda_id: "A", nome: "Pasto A", area_ha: 10, deleted_at: null } as Pasto,
      { id: "pasto-b", fazenda_id: "B", nome: "Pasto B", area_ha: 20, deleted_at: null } as Pasto,
    ]);
    const view = () => <MemoryRouter><Pastos /></MemoryRouter>;
    const { rerender } = render(view());
    expect(await screen.findByText("Pasto A")).toBeInTheDocument();
    auth.farm = "B"; rerender(view());
    expect(screen.queryByText("Pasto A")).not.toBeInTheDocument();
    expect(screen.getByText("Carregando pastos...")).toBeInTheDocument();
    expect(await screen.findByText("Pasto B")).toBeInTheDocument();
  });
});


describe("troca de fazenda na lista de lotes", () => {
  it("não exibe lotes da fazenda anterior enquanto consulta a nova", async () => {
    await db.state_lotes.bulkPut([
      { id: "lote-a", fazenda_id: "A", nome: "Lote A", status: "ativo", deleted_at: null } as Lote,
      { id: "lote-b", fazenda_id: "B", nome: "Lote B", status: "ativo", deleted_at: null } as Lote,
    ]);
    await db.state_animais.bulkPut([
      { id: "animal-a1", fazenda_id: "A", lote_id: "lote-a" },
      { id: "animal-a2", fazenda_id: "A", lote_id: "lote-a" },
    ] as never[]);
    const view = () => <MemoryRouter><Lotes /></MemoryRouter>;
    const { rerender } = render(view());
    expect(await screen.findByText("Lote A")).toBeInTheDocument();
    expect((await screen.findAllByText("2")).length).toBeGreaterThan(0);
    auth.farm = "B"; rerender(view());
    expect(screen.queryByText("Lote A")).not.toBeInTheDocument();
    expect(screen.getByText("Carregando lotes...")).toBeInTheDocument();
    expect(await screen.findByText("Lote B")).toBeInTheDocument();
    expect(screen.queryByText("2")).not.toBeInTheDocument();
  });
});
