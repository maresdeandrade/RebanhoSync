import { buildEventGesture } from "@/lib/events/buildEventGesture";
import { EventValidationError } from "@/lib/events/validators";

const base = {
  dominio: "movimentacao" as const,
  fazendaId: "fazenda-1", loteId: "lote-1", fromLoteId: "lote-1", toLoteId: "lote-1",
  movementKind: "lote_pasto" as const, fromPastoId: "pasto-a", toPastoId: "pasto-b", allowDestinationNull: true,
};

describe("validações de movimentação", () => {
  it("rejeita origem e destino de pasto iguais", () => {
    expect(() => buildEventGesture({ ...base, toPastoId: "pasto-a" })).toThrow(EventValidationError);
  });
  it("rejeita origem e destino de pasto ausentes", () => {
    expect(() => buildEventGesture({ ...base, fromPastoId: null, toPastoId: null })).toThrow(EventValidationError);
  });
  it("rejeita movimentação animal para o mesmo lote", () => {
    expect(() => buildEventGesture({ dominio: "movimentacao", fazendaId: "fazenda-1", animalId: "animal-1", fromLoteId: "lote-1", toLoteId: "lote-1" })).toThrow(EventValidationError);
  });
  it("movimentação animal não emite UPDATE genérico de lote", () => {
    const result = buildEventGesture({ dominio: "movimentacao", fazendaId: "fazenda-1", animalId: "animal-1", loteId: "lote-1", fromLoteId: "lote-1", toLoteId: "lote-2", applyLoteStateUpdate: true });
    expect(result.ops.filter(op => op.table === "lotes")).toHaveLength(0);
  });
});
