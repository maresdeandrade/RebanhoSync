import { expect, it } from "vitest";
import { buildEventGesture } from "../buildEventGesture";

it("não produz operações genéricas para movimento operacional de lote entre pastos", () => {
  expect(() => buildEventGesture({ dominio: "movimentacao", fazendaId: "farm", loteId: "lot", fromLoteId: "lot", toLoteId: "lot", movementKind: "lote_pasto", fromPastoId: "a", toPastoId: "b", applyLoteStateUpdate: true })).toThrow("LOT_PASTURE_SPECIALIZED_COMMAND_REQUIRED");
});

it("mantém complemento histórico de lote sem atualizar projeção", () => {
  const result = buildEventGesture({ dominio: "movimentacao", fazendaId: "farm", loteId: "lot", fromLoteId: "lot", toLoteId: "lot", fromPastoId: "a", toPastoId: "b", corrigeEventoId: "original" });
  expect(result.ops.map(op => op.table)).toEqual(["eventos", "eventos_movimentacao"]);
  expect(result.ops[0].record.corrige_evento_id).toBe("original");
});
