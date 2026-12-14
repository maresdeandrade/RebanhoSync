import type { ReproductionEventData } from "@/components/events/ReproductionForm";

export function resolveRegistrarReproducaoValidationIssue(
  data: ReproductionEventData,
) {
  if (data.tipo === "parto") {
    if (data.episodeLinkMethod === "unlinked") {
      return "Parto exige vínculo com evento anterior (Cobertura/IA). Selecione um episódio.";
    }

    if (data.episodeLinkMethod === "manual" && !data.episodeEventoId) {
      return "Selecione o evento de serviço para vincular o parto.";
    }
    if (!data.crias?.length || data.crias.some(cria => !cria.resultado)) {
      return "Informe o resultado de cada nascimento.";
    }
    if (data.crias.some(cria => cria.resultado === "vivo" && !cria.sexo)) {
      return "Informe o sexo de cada cria viva para realizar o cadastro.";
    }
  }

  if ((data.tipo === "cobertura" || data.tipo === "IA") && !data.machoId) {
    return "Macho e obrigatorio para Cobertura/IA.";
  }

  return null;
}
