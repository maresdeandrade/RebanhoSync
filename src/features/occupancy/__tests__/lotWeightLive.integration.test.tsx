/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { render, renderHook, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ activeFarmId: "farm-weight-test" }) }));
import { db } from "@/lib/offline/db";
import { useOccupancyData } from "../useOccupancyData";
import { presentObservedOccupancyPerformance } from "../observedOccupancyPerformanceAdapter";
import { calculateLoteMetrics } from "../cockpitManejoAdapter";
import Lotes from "@/pages/Lotes";

const farm = "farm-weight-test";
const lot = "lot-weight-test";
const animal = "animal-weight-test";
const reference = "2026-02-01T00:00:00.000Z";

async function seed(weights: Array<{ id: string; date: string; kg: number }>) {
  await db.state_lotes.put({ id: lot, fazenda_id: farm, nome: "Teste", status: "ativo", payload: {} } as never);
  await db.state_animais.put({ id: animal, fazenda_id: farm, identificacao: "TESTE", status: "ativo", sexo: "F", lote_id: lot, payload: {} } as never);
  const entry = { id: "entry", fazenda_id: farm, dominio: "movimentacao", animal_id: animal, lote_id: null, occurred_at: "2026-01-01T00:00:00.000Z", payload: {}, deleted_at: null };
  const events = [entry, ...weights.map((w) => ({ id: w.id, fazenda_id: farm, dominio: "pesagem", animal_id: animal, lote_id: null, occurred_at: w.date, payload: {}, deleted_at: null }))];
  const details = weights.map((w) => ({ evento_id: w.id, fazenda_id: farm, peso_kg: w.kg, deleted_at: null }));
  await db.event_eventos.bulkPut(events as never[]);
  await db.event_eventos_movimentacao.put({ evento_id: "entry", fazenda_id: farm, from_lote_id: null, to_lote_id: lot, payload: {}, deleted_at: null } as never);
  await db.event_eventos_pesagem.bulkPut(details as never[]);
  return { events, details };
}

describe("peso factual no read model de ocupação", () => {
  beforeEach(async () => { await db.open(); await Promise.all(db.tables.map((table) => table.clear())); });
  it.each([
    ["positivo", [{ id: "w1", date: "2026-01-02T00:00:00.000Z", kg: 200 }, { id: "w2", date: "2026-01-10T00:00:00.000Z", kg: 240 }], 240, "partial"],
    ["ausente", [], null, "empty"],
    ["conflitante", [{ id: "w1", date: "2026-01-02T00:00:00.000Z", kg: 200 }, { id: "w2", date: "2026-01-10T00:00:00.000Z", kg: 240 }, { id: "w3", date: "2026-01-10T00:00:00.000Z", kg: 250 }], null, "bloqueado"],
  ] as const)("concilia listagem e detalhe com peso %s", async (_scenario, weights, expected, status) => {
    const { events, details } = await seed([...weights]);
    const { result } = renderHook(() => useOccupancyData(farm, reference));
    await waitFor(() => expect(result.current.observedLotPerformanceById.has(lot)).toBe(true));
    await waitFor(() => {
      const aggregate = result.current.observedLotPerformanceById.get(lot);
      const list = presentObservedOccupancyPerformance(aggregate);
      const detail = calculateLoteMetrics(lot, reference, 90, [{ id: animal, fazenda_id: farm, lote_id: lot, status: "ativo", sexo: "F", payload: {} } as never], events as never[], details as never[], [], [], [], undefined, aggregate);
      expect(list.finalWeightKg).toBe(expected);
      expect(detail.pesoMedio).toBe(expected);
      expect(list.status.status).toBe(status);
      expect(detail.pesoStatus.status).toBe(status);
    });
  });

  it("atualiza o peso na listagem já aberta quando chega nova pesagem factual", async () => {
    await seed([{ id: "w1", date: "2026-01-02T00:00:00.000Z", kg: 200 }]);
    render(<MemoryRouter><Lotes /></MemoryRouter>);
    await screen.findByText("Dados indisponíveis");
    await new Promise((resolve) => setTimeout(resolve, 30));
    const occurredAt = new Date().toISOString();
    await db.event_eventos.put({ id: "w-live", fazenda_id: farm, dominio: "pesagem", animal_id: animal, lote_id: null, occurred_at: occurredAt, payload: {}, deleted_at: null } as never);
    await db.event_eventos_pesagem.put({ evento_id: "w-live", fazenda_id: farm, peso_kg: 240, deleted_at: null } as never);
    expect(await screen.findByText("240.0 kg", {}, { timeout: 5000 })).toBeTruthy();
  });
});
