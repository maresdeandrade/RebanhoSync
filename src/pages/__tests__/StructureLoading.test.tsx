/** @vitest-environment jsdom */
import "@testing-library/jest-dom";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";

const state = vi.hoisted(() => ({ lotes: undefined as unknown, pastos: undefined as unknown, farm: "farm-1" as string | null }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ activeFarmId: state.farm }) }));
vi.mock("@/hooks/useLotes", () => ({ useLotes: () => state.lotes }));
vi.mock("dexie-react-hooks", () => ({ useLiveQuery: (query: () => unknown) => query.toString().includes('db.state_pastos') ? state.pastos : undefined }));
vi.mock("@/features/occupancy/useOccupancyData", () => ({ useOccupancyData: () => ({ observedLotPerformanceById: new Map() }) }));
import Lotes from "@/pages/Lotes";
import Pastos from "@/pages/Pastos";

afterEach(() => { cleanup(); state.lotes = undefined; state.pastos = undefined; state.farm = "farm-1"; });
describe("estado das listas de lotes e pastos", () => {
  it("não apresenta zero ou vazio enquanto lotes estão carregando", () => {
    render(<MemoryRouter><Lotes /></MemoryRouter>);
    expect(screen.getByText("Carregando lotes...")).toBeInTheDocument();
    expect(screen.queryByText("Nenhum lote cadastrado")).not.toBeInTheDocument();
    expect(screen.queryByText("0 lotes")).not.toBeInTheDocument();
  });
  it("distingue lote vazio confirmado de carregamento", () => {
    state.lotes = [];
    render(<MemoryRouter><Lotes /></MemoryRouter>);
    expect(screen.getByText("Nenhum lote cadastrado")).toBeInTheDocument();
    expect(screen.getByText("0 lotes")).toBeInTheDocument();
  });
  it("não apresenta zero ou vazio enquanto pastos estão carregando", () => {
    render(<MemoryRouter><Pastos /></MemoryRouter>);
    expect(screen.getByText("Carregando pastos...")).toBeInTheDocument();
    expect(screen.queryByText("Nenhum pasto cadastrado")).not.toBeInTheDocument();
    expect(screen.queryByText("0 pastos")).not.toBeInTheDocument();
  });
  it("distingue pasto vazio confirmado de carregamento", () => {
    state.pastos = [];
    render(<MemoryRouter><Pastos /></MemoryRouter>);
    expect(screen.getByText("Nenhum pasto cadastrado")).toBeInTheDocument();
    expect(screen.getByText("0 pastos")).toBeInTheDocument();
  });
  it("distingue área parcial e área zero informada", () => {
    state.pastos = [
      { id: "p1", fazenda_id: "farm-1", nome: "A", area_ha: 0 },
      { id: "p2", fazenda_id: "farm-1", nome: "B", area_ha: null },
    ];
    const { rerender } = render(<MemoryRouter><Pastos /></MemoryRouter>);
    expect(screen.getByText("0.0 ha · cobertura parcial")).toBeInTheDocument();
    state.pastos = [{ id: "p1", fazenda_id: "farm-1", nome: "A", area_ha: 0 }];
    rerender(<MemoryRouter><Pastos /></MemoryRouter>);
    expect(screen.getByText("0.0 ha")).toBeInTheDocument();
  });
  it("não trata fazenda ausente como lista vazia", () => {
    state.farm = null; state.lotes = []; state.pastos = [];
    const { unmount } = render(<MemoryRouter><Lotes /></MemoryRouter>);
    expect(screen.getByText("Selecione uma fazenda para consultar os lotes.")).toBeInTheDocument();
    expect(screen.queryByText("Nenhum lote cadastrado")).not.toBeInTheDocument();
    unmount();
    render(<MemoryRouter><Pastos /></MemoryRouter>);
    expect(screen.getByText("Selecione uma fazenda para consultar os pastos.")).toBeInTheDocument();
    expect(screen.queryByText("Nenhum pasto cadastrado")).not.toBeInTheDocument();
  });
});
