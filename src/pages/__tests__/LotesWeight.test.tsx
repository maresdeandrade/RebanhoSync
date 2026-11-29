/** @vitest-environment jsdom */
import "@testing-library/jest-dom";
import { render, screen, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ performance: null as Record<string, unknown> | null, reference: "", factualClock: undefined as string | undefined }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ activeFarmId: "farm-1" }) }));
vi.mock("@/hooks/useLotes", () => ({ useLotes: () => [{ id: "lot-1", fazenda_id: "farm-1", nome: "Teste", status: "ativo", payload: { peso_medio_kg: 999 } }] }));
vi.mock("dexie-react-hooks", () => ({ useLiveQuery: (query: () => unknown) => query.toString().includes("db.event_eventos.where") ? fixture.factualClock : undefined }));
vi.mock("@/features/occupancy/useOccupancyData", () => ({ useOccupancyData: (_farm: string, reference: string) => { fixture.reference = reference; return { observedLotPerformanceById: new Map(fixture.performance ? [["lot-1", fixture.performance]] : []) }; } }));

import Lotes from "@/pages/Lotes";

describe("peso da listagem de lotes", () => {
  afterEach(() => { cleanup(); fixture.performance = null; fixture.factualClock = undefined; vi.useRealTimers(); });
  it("não apresenta o payload sem evidência como peso factual", () => {
    render(<MemoryRouter><Lotes /></MemoryRouter>);
    expect(screen.queryByText("999 kg")).not.toBeInTheDocument();
    expect(screen.getByText("Dados indisponíveis")).toBeInTheDocument();
  });
  it("apresenta o peso final observado do mesmo agregado do detalhe", () => {
    fixture.performance = { fazendaId: "farm-1", coverage: "PARTIAL_WEIGHT_COVERAGE", calculatedIntervals: 1, unavailableIntervals: 1, meanInitialObservedWeightKg: 270, meanFinalObservedWeightKg: 310, meanWeightDeltaKg: 40, meanObservedGmdKgPerDay: 1 };
    render(<MemoryRouter><Lotes /></MemoryRouter>);
    expect(screen.getByText("310.0 kg")).toBeInTheDocument();
    expect(screen.queryByText("999 kg")).not.toBeInTheDocument();
    expect(screen.getByText("Peso final observado")).toBeInTheDocument();
  });
  it("não apresenta valor quando há conflito factual", () => {
    fixture.performance = { fazendaId: "farm-1", coverage: "CONFLICT", calculatedIntervals: 1, meanFinalObservedWeightKg: 310 };
    render(<MemoryRouter><Lotes /></MemoryRouter>);
    expect(screen.getByText("Conflito factual")).toBeInTheDocument();
    expect(screen.queryByText("310.0 kg")).not.toBeInTheDocument();
    expect(screen.queryByText("999 kg")).not.toBeInTheDocument();
  });
  it("mantém a referência em renderizações e a atualiza quando os fatos mudam", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-01T12:00:00Z"));
    const view = () => <MemoryRouter><Lotes /></MemoryRouter>;
    const { rerender } = render(view());
    expect(fixture.reference).toBe("2026-04-01T12:00:00.000Z");
    vi.setSystemTime(new Date("2026-04-01T12:01:00Z"));
    rerender(view());
    expect(fixture.reference).toBe("2026-04-01T12:00:00.000Z");
    fixture.factualClock = "2026-04-01T12:01:00.000Z";
    rerender(view());
    expect(fixture.reference).toBe("2026-04-01T12:01:00.000Z");
  });
});
