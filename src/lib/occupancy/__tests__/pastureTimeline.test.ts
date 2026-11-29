import { describe, expect, it } from "vitest";
import type { Evento, EventoMovimentacao } from "@/lib/offline/types";
import { selectPastureTimelineEvents } from "../pastureTimeline";

const event = (id: string, date: string, dominio: string, animal_id: string | null, lote_id: string | null = null) => ({
  id, fazenda_id: "farm", occurred_at: date, dominio, animal_id, lote_id, deleted_at: null, payload: {},
} as Evento);
const detail = (evento_id: string, from_lote_id: string | null, to_lote_id: string | null, from_pasto_id: string | null, to_pasto_id: string | null) => ({
  evento_id, fazenda_id: "farm", from_lote_id, to_lote_id, from_pasto_id, to_pasto_id, deleted_at: null,
} as EventoMovimentacao);

describe("linha do tempo factual do pasto", () => {
  it("inclui avaliação explicitamente vinculada sem exigir ocupação animal", () => {
    const ronda = event("ronda", "2026-02-01T00:00:00Z", "pastagem", null);
    const result = selectPastureTimelineEvents({ events: [ronda], movementDetails: [], evaluationEventIds: ["ronda"], fazendaId: "farm", pastoId: "pasto", referenceDate: "2026-07-01T00:00:00Z" });
    expect(result.map((item) => item.id)).toEqual(["ronda"]);
  });
  it("não atribui evento sem histórico nem movimento de outra fazenda", () => {
    const isolated = event("sem-historico", "2026-02-01T00:00:00Z", "pesagem", "animal");
    const otherFarmEvent = { ...event("estrangeiro", "2026-02-02T00:00:00Z", "movimentacao", null), fazenda_id: "outra" };
    const foreignMove = { ...detail("estrangeiro", "lote", "lote", null, "pasto"), fazenda_id: "outra" };
    expect(selectPastureTimelineEvents({ events: [isolated, otherFarmEvent], movementDetails: [foreignMove], fazendaId: "farm", pastoId: "pasto", referenceDate: "2026-07-01T00:00:00Z" })).toEqual([]);
  });
  it("atribui eventos individuais apenas ao intervalo comprovado e mantém movimentos diretos", () => {
    const events = [
      event("pasto-entrada", "2026-01-01T00:00:00Z", "movimentacao", null, "lote"),
      event("animal-entrada", "2026-02-01T00:00:00Z", "movimentacao", "animal"),
      event("antes", "2026-01-15T00:00:00Z", "pesagem", "animal"),
      event("durante", "2026-02-15T00:00:00Z", "pesagem", "animal"),
      event("pasto-saida", "2026-03-01T00:00:00Z", "movimentacao", null, "lote"),
      event("depois", "2026-03-15T00:00:00Z", "pesagem", "animal"),
    ];
    const movementDetails = [
      detail("pasto-entrada", "lote", "lote", null, "pasto"),
      detail("animal-entrada", null, "lote", null, null),
      detail("pasto-saida", "lote", "lote", "pasto", "outro"),
    ];
    events[0].payload = { tipo_movimentacao: "lote_pasto" };
    events[4].payload = { tipo_movimentacao: "lote_pasto" };
    const ids = selectPastureTimelineEvents({ events, movementDetails, fazendaId: "farm", pastoId: "pasto", referenceDate: "2026-07-01T00:00:00Z" }).map((e) => e.id);
    expect(ids).toContain("durante");
    expect(ids).toContain("pasto-entrada");
    expect(ids).toContain("pasto-saida");
    expect(ids).not.toContain("antes");
    expect(ids).not.toContain("depois");
  });
});
