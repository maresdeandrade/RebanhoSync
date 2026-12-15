import type { NutricaoEventInput } from "../types";
import type { EventValidationIssue } from "./common";

export const validateNutricaoInput = (
  input: NutricaoEventInput,
): EventValidationIssue[] => {
  const issues: EventValidationIssue[] = [];

  if (!input.alimentoNome?.trim()) {
    issues.push({
      code: "REQUIRED",
      field: "alimentoNome",
      message: "Alimento obrigatorio.",
    });
  }

  const weaning = input.quantidadeKg === null && input.payload?.journey === "cria" &&
    input.payload?.milestone_key === "desmame" && input.payload?.procedimento === "desmame" &&
    !input.gerarBaixaEstoque && !input.insumoId && !input.insumoLoteId && !input.quantidadeConsumida;
  if (!weaning && (typeof input.quantidadeKg !== "number" || !Number.isFinite(input.quantidadeKg) || input.quantidadeKg <= 0)) {
    issues.push({
      code: "INVALID_RANGE",
      field: "quantidadeKg",
      message: "Quantidade deve ser maior que zero.",
    });
  }

  return issues;
};

