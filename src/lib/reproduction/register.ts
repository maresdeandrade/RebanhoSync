import { deterministicUuidFromText } from "./deterministicUuid";
import { ANIMAL_SPECIES_OPTIONS } from "@/lib/animals/species";
import { ANIMAL_BREED_OPTIONS } from "@/lib/animals/catalogs";
import type { ReproductionCalfDraft } from "@/components/events/ReproductionForm";
import { buildEventGesture } from "@/lib/events/buildEventGesture";
import {
  EventValidationError,
  type EventValidationIssue,
} from "@/lib/events/validators";
import { db } from "@/lib/offline/db";
import { requireTenantSensitiveAccess } from "@/lib/offline/localReadBoundary";
import { createGesture } from "@/lib/offline/ops";
import type { EventGestureBuildResult } from "@/lib/events/types";
import type {
  Evento,
  EventoReproducao,
  OperationInput,
  ReproTipoEnum,
  SanitarioAgendaCreateDraftV2,
} from "@/lib/offline/types";
import { buildAnimalTaxonomyFactsPayload } from "@/lib/animals/taxonomy";
import { buildUmbigoCareSanitarioAgendaV2 } from "@/lib/reproduction/calfJourney";
import { getBirthEventId } from "@/lib/reproduction/neonatal";
import { canEnqueueBirthSanitaryAgendaV2 } from "@/lib/sanitario/agenda/sanitaryPlanningSyncV2";
import {
  addReproductiveDays,
  reproductiveInstantKey,
  reproductiveCivilDate,
  reproductiveLocalInstant,
  reproductiveEpisodeAfter,
  rebuildReproductiveProjection,
  reproductiveTaxonomyPatch,
  type ReproductiveProjection,
  type ReproductiveProjectionEvent,
} from "@/lib/reproduction/status";

export interface ReproductionDraftInput {
  tipo: ReproTipoEnum;
  dataOcorrencia?: string;
  horaOcorrencia?: string;
  machoId?: string | null;
  observacoes?: string;
  resultadoDiagnostico?: string;
  dataPrevistaParto?: string | null;
  dataParto?: string;
  numeroCrias?: number;
  resultadosCrias?: Array<"vivo" | "natimorto">;
  detalhesNatimortos?: Array<{ ordem: number; sexo: "F" | "M" }>;
  crias?: ReproductionCalfDraft[];
  tecnicaLivre?: string;
  reprodutorTag?: string;
  loteSemen?: string;
  doseSemenRef?: string;
  episodeEventoId?: string | null;
  episodeLinkMethod?: "manual" | "auto_last_open_service" | "unlinked";
}

export interface BuildReproductionGestureInput {
  fazendaId: string;
  animalId: string;
  eventId?: string;
  corrigeEventoId?: string | null;
  sourceTaskId?: string | null;
  occurredAt?: string;
  data: ReproductionDraftInput;
  animalIdentificacao?: string;
  loteId?: string | null;
  paiId?: string | null;
  maeEspecie?: string | null;
  maeRaca?: string | null;
}

export interface ReproductionGestureBuildResult
  extends EventGestureBuildResult {
  calfIds: string[];
  sanitarioAgendaV2: SanitarioAgendaCreateDraftV2[];
}

function normalizeDateKey(value: string | null | undefined) {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 10);
}

function isValidDateKey(value: string | null | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

function addGestationDays(value: string | null | undefined, days: number) {
  return value ? addReproductiveDays(value, days) : null;
}

function throwReproIssues(issues: EventValidationIssue[]): never {
  throw new EventValidationError(issues);
}

function pendingOccurrence(input: BuildReproductionGestureInput, occurredAt: string) {
  return { occurred_at: occurredAt, payload: input.data.dataOcorrencia && !input.data.horaOcorrencia
    ? { occurrence_precision: "day", occurrence_date: input.data.dataOcorrencia } : {} };
}

function throwReproIssue(code: string, field: string, message: string): never {
  return throwReproIssues([{ code, field, message }]);
}

const CORRECTABLE_REPRO_TYPES = new Set<ReproTipoEnum>([
  "diagnostico",
  "parto",
  "aborto",
]);

function hasOwn(value: object, key: string) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function isReproductiveCorrectionEvent(event: Evento) {
  const value = event.payload.reproduction_correction;
  return Boolean(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      (value as Record<string, unknown>).nature === "correction",
  );
}

async function validateCorrectionAncestry(
  corrected: Evento,
  correctedDetail: EventoReproducao,
) {
  const visited = new Set<string>();
  let event = corrected;
  let detail = correctedDetail;
  while (event.corrige_evento_id) {
    if (visited.has(event.id) || !isReproductiveCorrectionEvent(event)) {
      throwReproIssue(
        "REPRO_CORRECTION_CHAIN_INVALID",
        "corrigeEventoId",
        "A cadeia factual corrigida possui ciclo ou elo invalido.",
      );
    }
    visited.add(event.id);
    const [parent, parentDetail] = await Promise.all([
      db.event_eventos.get(event.corrige_evento_id),
      db.event_eventos_reproducao.get(event.corrige_evento_id),
    ]);
    if (
      !parent ||
      !parentDetail ||
      parent.deleted_at ||
      parentDetail.deleted_at ||
      parent.fazenda_id !== event.fazenda_id ||
      parentDetail.fazenda_id !== detail.fazenda_id ||
      parent.animal_id !== event.animal_id ||
      parentDetail.tipo !== detail.tipo
    ) {
      throwReproIssue(
        "REPRO_CORRECTION_CHAIN_INVALID",
        "corrigeEventoId",
        "A cadeia factual corrigida possui ciclo ou elo invalido.",
      );
    }
    event = parent;
    detail = parentDetail;
  }
}

function readDraftFromFact(event: Evento, detail: EventoReproducao) {
  const payload = detail.payload as Record<string, unknown>;
  return {
    tipo: detail.tipo,
    dataOcorrencia: event.payload?.occurrence_precision === "day" && typeof event.payload?.occurrence_date === "string"
      ? event.payload.occurrence_date : undefined,
    machoId: detail.macho_id,
    observacoes: event.observacoes ?? undefined,
    resultadoDiagnostico:
      typeof payload.resultado === "string" ? payload.resultado : undefined,
    dataPrevistaParto:
      typeof payload.data_prevista_parto === "string"
        ? payload.data_prevista_parto
        : undefined,
    dataParto:
      typeof payload.data_parto_real === "string"
        ? payload.data_parto_real
        : undefined,
    numeroCrias:
      typeof payload.numero_crias === "number" ? payload.numero_crias : undefined,
    resultadosCrias: Array.isArray(payload.resultados_crias) ? payload.resultados_crias : undefined,
    detalhesNatimortos: Array.isArray(payload.detalhes_natimortos) ? payload.detalhes_natimortos : undefined,
    tecnicaLivre:
      typeof payload.tecnica_livre === "string" ? payload.tecnica_livre : undefined,
    reprodutorTag:
      typeof payload.reprodutor_tag === "string" ? payload.reprodutor_tag : undefined,
    loteSemen:
      typeof payload.lote_semen === "string" ? payload.lote_semen : undefined,
    doseSemenRef:
      typeof payload.dose_semen_ref === "string" ? payload.dose_semen_ref : undefined,
    episodeEventoId:
      typeof payload.episode_evento_id === "string"
        ? payload.episode_evento_id
        : null,
    episodeLinkMethod:
      payload.episode_link_method === "manual" ||
      payload.episode_link_method === "auto_last_open_service" ||
      payload.episode_link_method === "unlinked"
        ? payload.episode_link_method
        : undefined,
  } satisfies ReproductionDraftInput;
}

async function resolveCorrectionInput(
  input: BuildReproductionGestureInput,
): Promise<BuildReproductionGestureInput> {
  if (!input.corrigeEventoId) return input;
  if (!input.eventId) {
    throwReproIssue(
      "REPRO_CORRECTION_ID_REQUIRED",
      "eventId",
      "A correcao exige identidade estavel propria.",
    );
  }
  if (input.eventId === input.corrigeEventoId) {
    throwReproIssue(
      "REPRO_CORRECTION_CYCLE",
      "corrigeEventoId",
      "A correcao nao pode apontar para si mesma.",
    );
  }

  const [corrected, correctedDetail, directChildren] = await Promise.all([
    db.event_eventos.get(input.corrigeEventoId),
    db.event_eventos_reproducao.get(input.corrigeEventoId),
    db.event_eventos
      .filter(
        (event) =>
          event.corrige_evento_id === input.corrigeEventoId &&
          event.id !== input.eventId &&
          !event.deleted_at,
      )
      .toArray(),
  ]);
  if (!corrected || !correctedDetail || corrected.deleted_at || correctedDetail.deleted_at) {
    throwReproIssue(
      "REPRO_CORRECTION_SOURCE_NOT_FOUND",
      "corrigeEventoId",
      "O fato reprodutivo corrigido nao existe.",
    );
  }
  if (
    corrected.fazenda_id !== input.fazendaId ||
    correctedDetail.fazenda_id !== input.fazendaId
  ) {
    throwReproIssue(
      "REPRO_CORRECTION_FARM_MISMATCH",
      "corrigeEventoId",
      "O fato corrigido pertence a outra fazenda.",
    );
  }
  if (corrected.animal_id !== input.animalId) {
    throwReproIssue(
      "REPRO_CORRECTION_ANIMAL_MISMATCH",
      "corrigeEventoId",
      "O fato corrigido pertence a outra matriz.",
    );
  }
  if (
    corrected.dominio !== "reproducao" ||
    !CORRECTABLE_REPRO_TYPES.has(correctedDetail.tipo) ||
    correctedDetail.tipo !== input.data.tipo
  ) {
    throwReproIssue(
      "REPRO_CORRECTION_TYPE_UNSUPPORTED",
      "corrigeEventoId",
      "A correcao exige diagnostico, parto ou aborto do mesmo tipo.",
    );
  }
  if (directChildren.length > 0) {
    throwReproIssue(
      "REPRO_CORRECTION_CHAIN_BRANCH_CONFLICT",
      "corrigeEventoId",
      "O ponto factual ja possui uma correcao vigente.",
    );
  }
  await validateCorrectionAncestry(corrected, correctedDetail);
  const sourceData = readDraftFromFact(corrected, correctedDetail);
  if (input.occurredAt && reproductiveInstantKey(input.occurredAt) !== reproductiveInstantKey(corrected.occurred_at) && !hasOwn(input.data, "dataOcorrencia")) {
    sourceData.dataOcorrencia = undefined;
  }
  if (correctedDetail.tipo === "parto") {
    const immutableFields: Array<keyof ReproductionDraftInput> = [
      "dataParto",
      "numeroCrias",
      "resultadosCrias",
      "detalhesNatimortos",
      "episodeEventoId",
      "machoId",
    ];
    const changedField = immutableFields.find(
      (field) =>
        hasOwn(input.data, field) &&
        canonicalize(input.data[field]) !== canonicalize(sourceData[field]),
    );
    if (
      changedField || hasOwn(input.data, "crias") ||
      (hasOwn(input.data, "dataOcorrencia") && input.data.dataOcorrencia !== sourceData.dataOcorrencia) ||
      hasOwn(input.data, "horaOcorrencia") ||
      (input.occurredAt && input.occurredAt !== corrected.occurred_at)
    ) {
      throwReproIssue(
        "REPRO_CORRECTION_BIRTH_FIELDS_UNSUPPORTED",
        changedField ?? "occurredAt",
        "Parto permite corrigir apenas observacao sem reescrever crias.",
      );
    }
    return {
      ...input,
      occurredAt: corrected.occurred_at,
      data: {
        ...sourceData,
        observacoes: hasOwn(input.data, "observacoes")
          ? input.data.observacoes
          : sourceData.observacoes,
      },
    };
  }

  return {
    ...input,
    occurredAt: input.occurredAt ?? corrected.occurred_at,
    data: {
      ...sourceData,
      ...input.data,
      dataPrevistaParto: hasOwn(input.data, "dataPrevistaParto")
        ? input.data.dataPrevistaParto
        : sourceData.dataPrevistaParto,
      episodeEventoId: hasOwn(input.data, "episodeEventoId")
        ? input.data.episodeEventoId
        : sourceData.episodeEventoId,
    },
  };
}


function buildGeneratedCalves(
  eventId: string,
  occurredAt: string,
  {
    animalId,
    animalIdentificacao,
    loteId = null,
    paiId = null,
    maeEspecie = null,
    maeRaca = null,
    data,
  }: Pick<
    BuildReproductionGestureInput,
    "animalId" | "animalIdentificacao" | "loteId" | "paiId" | "maeEspecie" | "maeRaca" | "data"
  >,
): {
  calfIds: string[];
  ops: OperationInput[];
  sanitarioAgendaV2: SanitarioAgendaCreateDraftV2[];
} {
  if (data.tipo !== "parto") {
    return { calfIds: [], ops: [], sanitarioAgendaV2: [] };
  }

  const requestedCount = Math.max(
    1,
    data.numeroCrias ?? data.crias?.length ?? 1,
  );
  const birthDate = (data.dataParto || occurredAt).slice(0, 10);
  const baseIdentificacao = animalIdentificacao || animalId.slice(0, 8);
  const token = birthDate.replaceAll("-", "").slice(2);

  if (!data.crias || data.crias.length !== requestedCount || data.crias.some(cria => cria.resultado !== "vivo" && cria.resultado !== "natimorto")) {
    throwReproIssues([{ code: "REPRO_BIRTH_OUTCOME_REQUIRED", field: "crias", message: "Informe o resultado de cada nascimento." }]);
  }
  const calfOps = Array.from(
    { length: requestedCount },
    (_, index): {
      calfId: string;
      ops: OperationInput[];
      sanitarioAgendaV2: SanitarioAgendaCreateDraftV2[];
    } | null => {
      const cria = data.crias?.[index];
      if (cria?.resultado === "natimorto") return null;
      if (cria?.sexo !== "F" && cria?.sexo !== "M") {
        throwReproIssues([{ code: "REPRO_CALF_SEX_REQUIRED", field: "crias", message: "Informe o sexo conhecido da cria viva." }]);
      }
      const species = cria?.especie ?? maeEspecie;
      const breed = cria?.raca ?? maeRaca;
      if (species != null && !ANIMAL_SPECIES_OPTIONS.some(option => option.value === species)) {
        throwReproIssues([{ code: "REPRO_CALF_SPECIES_INVALID", field: "crias", message: "Especie da cria invalida." }]);
      }
      if (cria?.raca != null && !ANIMAL_BREED_OPTIONS.some(option => option.value === cria.raca)) {
        throwReproIssues([{ code: "REPRO_CALF_BREED_INVALID", field: "crias", message: "Raca da cria invalida." }]);
      }
      const criaId =
        cria?.localId || deterministicUuidFromText(`${eventId}:calf:${index + 1}`);
      const sexo = cria.sexo;
      const calfRecord = {
        id: criaId,
        identificacao:
          cria?.identificacao?.trim() || `${baseIdentificacao}-${token}-C${index + 1}`,
        sexo,
        status: "ativo",
        lote_id: loteId,
        data_nascimento: birthDate,
        especie: species,
        data_entrada: null,
        data_saida: null,
        pai_id: paiId,
        mae_id: animalId,
        nome: cria?.nome?.trim() || null,
        rfid: null,
        origem: "nascimento",
        raca: breed,
        papel_macho: null,
        habilitado_monta: false,
        observacoes: null,
        payload: {
          generated_from: "evento_parto",
          birth_event_id: eventId,
          ordem_cria: index + 1,
        },
      };
      const umbigoAgenda = buildUmbigoCareSanitarioAgendaV2({
        calf: {
          id: calfRecord.id,
          identificacao: calfRecord.identificacao,
          lote_id: calfRecord.lote_id,
          data_nascimento: calfRecord.data_nascimento,
          payload: calfRecord.payload,
        },
        mother: {
          id: animalId,
          identificacao: animalIdentificacao || animalId.slice(0, 8),
        },
        createAgendaId: (dayOffset, slot) =>
          deterministicUuidFromText(
            `${eventId}:calf:${criaId}:cura_umbigo:d${dayOffset}:${slot}`,
          ),
      });

      return {
        calfId: criaId,
        ops: [
          {
            table: "animais",
            action: "INSERT",
            record: calfRecord,
          },
        ],
        sanitarioAgendaV2: umbigoAgenda,
      };
    },
  ).filter((calf): calf is NonNullable<typeof calf> => calf !== null);

  return {
    calfIds: calfOps.map((calf) => calf.calfId),
    ops: calfOps.flatMap((calf) => calf.ops),
    sanitarioAgendaV2: calfOps.flatMap((calf) => calf.sanitarioAgendaV2),
  };
}

async function resolvePartoContext(
  input: BuildReproductionGestureInput,
  occurredAt: string,
) {
  if (input.data.tipo !== "parto") {
    return {
      episodeEventoId: input.data.episodeEventoId ?? null,
      episodeLinkMethod: input.data.episodeLinkMethod,
      paiId: input.data.machoId ?? null,
      maeRaca: null,
    };
  }

  const mother = await db.state_animais.get(input.animalId);
  if (!mother || mother.deleted_at) {
    throwReproIssues([
      {
        code: "REPRO_PARTO_MOTHER_NOT_FOUND",
        field: "animalId",
        message: "A matriz do parto nao foi encontrada localmente.",
      },
    ]);
  }
  if (mother.fazenda_id !== input.fazendaId) {
    throwReproIssues([
      {
        code: "REPRO_PARTO_MOTHER_FARM_MISMATCH",
        field: "animalId",
        message: "A matriz do parto pertence a outra fazenda.",
      },
    ]);
  }

  const existingBirth = input.eventId ? await db.event_eventos_reproducao.get(input.eventId) : undefined;
  if (input.data.machoId && !input.corrigeEventoId && !existingBirth) {
    const sire = await db.state_animais.get(input.data.machoId);
    const birthDate = (input.data.dataParto || occurredAt).slice(0, 10);
    if (!sire || sire.fazenda_id !== input.fazendaId || sire.sexo !== "M" || sire.deleted_at || (sire.data_nascimento && sire.data_nascimento > birthDate)) {
      throwReproIssue("REPRO_PARTO_SIRE_INVALID", "machoId", "O pai confirmado deve ser um macho da fazenda nascido até a data do parto.");
    }
  }

  const history = await loadReproductiveHistory(
    input.fazendaId,
    input.animalId,
    input.eventId ?? "",
  );
  const pending = pendingOccurrence(input, occurredAt);
  const correctedAncestry = new Set<string>();
  let correctedId = input.corrigeEventoId;
  while (correctedId && !correctedAncestry.has(correctedId)) {
    correctedAncestry.add(correctedId);
    correctedId = history.find(event => event.id === correctedId)?.corrige_evento_id ?? null;
  }
  const ambiguous = history.some(event => !correctedAncestry.has(event.id) && addReproductiveDays(event.occurred_at, 0) === addReproductiveDays(occurredAt, 0) &&
    (pending.payload.occurrence_precision === "day" || event.payload?.occurrence_precision === "day" ||
      reproductiveInstantKey(event.occurred_at) === reproductiveInstantKey(occurredAt)));
  if (ambiguous) throwReproIssue("REPRO_EVENT_ORDER_AMBIGUOUS", "dataOcorrencia", "A ordem dos manejos no mesmo dia não pode ser determinada.");
  const currentProjection = rebuildReproductiveProjection(history.filter(event => reproductiveEpisodeAfter(pending, event)));
  const existingPartoDetail = input.eventId
    ? await db.event_eventos_reproducao.get(input.eventId)
    : null;
  const existingPartoPayload =
    existingPartoDetail?.tipo === "parto" &&
    existingPartoDetail.payload &&
    typeof existingPartoDetail.payload === "object"
      ? existingPartoDetail.payload
      : null;
  const existingEpisodeId =
    existingPartoPayload &&
    typeof existingPartoPayload.episode_evento_id === "string"
      ? existingPartoPayload.episode_evento_id
      : null;
  const existingLinkMethod: ReproductionDraftInput["episodeLinkMethod"] =
    existingPartoPayload &&
    (existingPartoPayload.episode_link_method === "manual" ||
      existingPartoPayload.episode_link_method === "auto_last_open_service" ||
      existingPartoPayload.episode_link_method === "unlinked")
      ? existingPartoPayload.episode_link_method
      : null;
  const replaysExistingParto = Boolean(
    existingPartoDetail &&
    (!input.data.episodeEventoId || input.data.episodeEventoId === existingEpisodeId),
  );
  const requestedEpisodeId = input.data.episodeEventoId ?? null;
  const episodeId =
    requestedEpisodeId ??
    (replaysExistingParto ? existingEpisodeId : currentProjection.currentEpisodeId);

  if (!episodeId) {
    return {
      episodeEventoId: null,
      episodeLinkMethod: "unlinked" as const,
      paiId: input.data.machoId ?? existingPartoDetail?.macho_id ?? null,
      maeEspecie: mother.especie,
      maeRaca: mother.raca,
    };
  }

  const [serviceEvent, serviceDetail] = await Promise.all([
    db.event_eventos.get(episodeId),
    db.event_eventos_reproducao.get(episodeId),
  ]);
  const issue = !serviceEvent || !serviceDetail
    ? "REPRO_PARTO_EPISODE_NOT_FOUND"
    : serviceEvent.fazenda_id !== input.fazendaId ||
        serviceDetail.fazenda_id !== input.fazendaId
      ? "REPRO_PARTO_EPISODE_FARM_MISMATCH"
      : serviceEvent.animal_id !== input.animalId
        ? "REPRO_PARTO_EPISODE_ANIMAL_MISMATCH"
        : serviceEvent.dominio !== "reproducao" ||
            (serviceDetail.tipo !== "cobertura" && serviceDetail.tipo !== "IA")
          ? "REPRO_PARTO_EPISODE_TYPE_INVALID"
          : serviceEvent.deleted_at || serviceDetail.deleted_at
            ? "REPRO_PARTO_EPISODE_DELETED"
            : reproductiveEpisodeAfter(serviceEvent, pendingOccurrence(input, occurredAt))
              ? "REPRO_PARTO_EPISODE_AFTER_BIRTH"
              : requestedEpisodeId &&
                  !replaysExistingParto &&
                  currentProjection.currentEpisodeId &&
                  currentProjection.currentEpisodeId !== requestedEpisodeId
                ? "REPRO_PARTO_EPISODE_NOT_CURRENT"
                : null;

  if (issue) {
    throwReproIssues([
      {
        code: issue,
        field: "episodeEventoId",
        message: "O episodio informado nao e compativel com este parto.",
      },
    ]);
  }

  return {
    episodeEventoId: episodeId,
    episodeLinkMethod: replaysExistingParto
      ? existingLinkMethod ?? ("manual" as const)
      : requestedEpisodeId
        ? "manual" as const
        : "auto_last_open_service" as const,
    paiId: input.data.machoId ?? null,
    maeEspecie: mother.especie,
    maeRaca: mother.raca,
  };
}

async function resolveAbortoContext(
  input: BuildReproductionGestureInput,
  occurredAt: string,
) {
  if (input.data.tipo !== "aborto") {
    return {
      episodeEventoId: input.data.episodeEventoId ?? null,
      episodeLinkMethod: input.data.episodeLinkMethod,
    };
  }

  const matrix = await db.state_animais.get(input.animalId);
  if (!matrix || matrix.deleted_at) {
    throwReproIssues([
      {
        code: "REPRO_ABORTO_MATRIX_NOT_FOUND",
        field: "animalId",
        message: "A matriz da perda gestacional nao foi encontrada localmente.",
      },
    ]);
  }
  if (matrix.fazenda_id !== input.fazendaId) {
    throwReproIssues([
      {
        code: "REPRO_ABORTO_MATRIX_FARM_MISMATCH",
        field: "animalId",
        message: "A matriz da perda gestacional pertence a outra fazenda.",
      },
    ]);
  }

  const history = await loadReproductiveHistory(
    input.fazendaId,
    input.animalId,
    input.eventId ?? "",
  );
  const currentProjection = rebuildReproductiveProjection(history);
  const existingDetail = input.eventId
    ? await db.event_eventos_reproducao.get(input.eventId)
    : null;
  const existingPayload =
    existingDetail?.tipo === "aborto" &&
    existingDetail.payload &&
    typeof existingDetail.payload === "object"
      ? existingDetail.payload
      : null;
  const existingEpisodeId =
    existingPayload && typeof existingPayload.episode_evento_id === "string"
      ? existingPayload.episode_evento_id
      : null;
  const existingLinkMethod: ReproductionDraftInput["episodeLinkMethod"] =
    existingPayload &&
    (existingPayload.episode_link_method === "manual" ||
      existingPayload.episode_link_method === "auto_last_open_service" ||
      existingPayload.episode_link_method === "unlinked")
      ? existingPayload.episode_link_method
      : null;
  const replaysExisting = Boolean(existingDetail && !input.data.episodeEventoId);
  const requestedEpisodeId = input.data.episodeEventoId ?? null;
  const episodeId =
    requestedEpisodeId ??
    (replaysExisting ? existingEpisodeId : currentProjection.currentEpisodeId);

  if (!episodeId) {
    return {
      episodeEventoId: null,
      episodeLinkMethod: "unlinked" as const,
    };
  }

  const [serviceEvent, serviceDetail] = await Promise.all([
    db.event_eventos.get(episodeId),
    db.event_eventos_reproducao.get(episodeId),
  ]);
  const issue = !serviceEvent || !serviceDetail
    ? "REPRO_ABORTO_EPISODE_NOT_FOUND"
    : serviceEvent.fazenda_id !== input.fazendaId ||
        serviceDetail.fazenda_id !== input.fazendaId
      ? "REPRO_ABORTO_EPISODE_FARM_MISMATCH"
      : serviceEvent.animal_id !== input.animalId
        ? "REPRO_ABORTO_EPISODE_ANIMAL_MISMATCH"
        : serviceEvent.dominio !== "reproducao" ||
            (serviceDetail.tipo !== "cobertura" && serviceDetail.tipo !== "IA")
          ? "REPRO_ABORTO_EPISODE_TYPE_INVALID"
          : serviceEvent.deleted_at || serviceDetail.deleted_at
            ? "REPRO_ABORTO_EPISODE_DELETED"
            : reproductiveEpisodeAfter(serviceEvent, pendingOccurrence(input, occurredAt))
              ? "REPRO_ABORTO_EPISODE_AFTER_LOSS"
              : null;

  if (issue) {
    throwReproIssues([
      {
        code: issue,
        field: "episodeEventoId",
        message: "O episodio informado nao e compativel com esta perda gestacional.",
      },
    ]);
  }

  return {
    episodeEventoId: episodeId,
    episodeLinkMethod: replaysExisting
      ? existingLinkMethod ?? ("manual" as const)
      : requestedEpisodeId
        ? "manual" as const
        : "auto_last_open_service" as const,
  };
}

async function resolveExpectedBirthDate({
  animalId,
  occurredAt,
  data,
}: Pick<BuildReproductionGestureInput, "animalId" | "occurredAt" | "data">) {
  if (data.dataPrevistaParto) {
    return normalizeDateKey(data.dataPrevistaParto);
  }

  if (data.tipo === "cobertura" || data.tipo === "IA") {
    return addGestationDays(occurredAt, 283);
  }

  if (data.tipo !== "diagnostico" || data.resultadoDiagnostico !== "positivo") {
    return null;
  }

  if (data.episodeLinkMethod === "manual" && data.episodeEventoId) {
    const sourceEvent = await db.event_eventos.get(data.episodeEventoId);
    return addGestationDays(sourceEvent?.occurred_at ?? null, 283);
  }

  if (
    data.episodeLinkMethod === "auto_last_open_service" ||
    !data.episodeLinkMethod
  ) {
    const history = await db.event_eventos
      .where("animal_id")
      .equals(animalId)
      .filter((event) => event.dominio === "reproducao" && !event.deleted_at)
      .reverse()
      .sortBy("occurred_at");

    for (const event of history) {
      const details = await db.event_eventos_reproducao.get(event.id);
      if (details && (details.tipo === "cobertura" || details.tipo === "IA")) {
        return addGestationDays(event.occurred_at, 283);
      }
    }
  }

  return null;
}

async function validateDiagnosticEpisodeAndResolveDpp(
  input: BuildReproductionGestureInput,
  occurredAt: string,
) {
  if (input.data.tipo !== "diagnostico") return null;

  const result = input.data.resultadoDiagnostico;
  if (result !== "positivo" && result !== "negativo") {
    throwReproIssues([
      {
        code: "REPRO_DIAGNOSIS_RESULT_REQUIRED",
        field: "resultadoDiagnostico",
        message: "Diagnostico exige resultado positivo ou negativo.",
      },
    ]);
  }

  const episodeId = input.data.episodeEventoId;
  if (!episodeId) {
    throwReproIssues([
      {
        code: "REPRO_DIAGNOSIS_EPISODE_REQUIRED",
        field: "episodeEventoId",
        message: "Diagnostico exige vinculo com uma cobertura ou IA.",
      },
    ]);
  }

  const [serviceEvent, serviceDetail] = await Promise.all([
    db.event_eventos.get(episodeId),
    db.event_eventos_reproducao.get(episodeId),
  ]);
  const issue = !serviceEvent || !serviceDetail
    ? {
        code: "REPRO_DIAGNOSIS_EPISODE_NOT_FOUND",
        message: "Cobertura ou IA vinculada nao foi encontrada.",
      }
    : serviceEvent.fazenda_id !== input.fazendaId ||
        serviceDetail.fazenda_id !== input.fazendaId
      ? {
          code: "REPRO_DIAGNOSIS_EPISODE_FARM_MISMATCH",
          message: "O episodio vinculado pertence a outra fazenda.",
        }
      : serviceEvent.animal_id !== input.animalId
        ? {
            code: "REPRO_DIAGNOSIS_EPISODE_ANIMAL_MISMATCH",
            message: "O episodio vinculado pertence a outra matriz.",
          }
        : serviceEvent.dominio !== "reproducao" ||
            (serviceDetail.tipo !== "cobertura" && serviceDetail.tipo !== "IA")
          ? {
              code: "REPRO_DIAGNOSIS_EPISODE_TYPE_INVALID",
              message: "Diagnostico so pode vincular cobertura ou IA.",
            }
          : serviceEvent.deleted_at || serviceDetail.deleted_at
            ? {
                code: "REPRO_DIAGNOSIS_EPISODE_DELETED",
                message: "O episodio vinculado nao esta ativo.",
              }
            : reproductiveEpisodeAfter(serviceEvent, pendingOccurrence(input, occurredAt))
              ? {
                  code: "REPRO_DIAGNOSIS_EPISODE_AFTER_DIAGNOSIS",
                  message: "O servico vinculado nao pode ocorrer depois do diagnostico.",
                }
              : null;

  if (issue) {
    throwReproIssues([
      {
        code: issue.code,
        field: "episodeEventoId",
        message: issue.message,
      },
    ]);
  }

  if (result === "negativo") {
    return { expectedBirthDate: null };
  }

  if (input.data.dataPrevistaParto) {
    if (!isValidDateKey(input.data.dataPrevistaParto)) {
      throwReproIssues([
        {
          code: "REPRO_DIAGNOSIS_DPP_INVALID",
          field: "dataPrevistaParto",
          message: "Data prevista de parto deve ser uma data valida.",
        },
      ]);
    }
    return { expectedBirthDate: input.data.dataPrevistaParto };
  }

  return {
    expectedBirthDate: addGestationDays(serviceEvent!.occurred_at, 283),
  };
}

async function loadReproductiveHistory(
  fazendaId: string,
  animalId: string,
  excludedEventId: string,
): Promise<ReproductiveProjectionEvent[]> {
  const events = await db.event_eventos
    .where("animal_id")
    .equals(animalId)
    .filter(
      (event) =>
        event.fazenda_id === fazendaId &&
        event.dominio === "reproducao" &&
        event.id !== excludedEventId &&
        !event.deleted_at,
    )
    .toArray();
  const details = await db.event_eventos_reproducao.bulkGet(
    events.map((event) => event.id),
  );

  return events.map((event, index) => ({
    ...event,
    details: details[index],
  }));
}

async function rebuildProjectionWithPendingEvent(
  input: BuildReproductionGestureInput,
  built: ReproductionGestureBuildResult,
) {
  const history = await loadReproductiveHistory(
    input.fazendaId,
    input.animalId,
    built.eventId,
  );
  const eventOp = built.ops.find(
    (op) => op.table === "eventos" && op.record.id === built.eventId,
  );
  const detailOp = built.ops.find(
    (op) =>
      op.table === "eventos_reproducao" &&
      op.record.evento_id === built.eventId,
  );
  if (!eventOp || !detailOp) {
    throw new Error("REPRO_PENDING_EVENT_INCOMPLETE");
  }

  history.push({
    id: built.eventId,
    fazenda_id: input.fazendaId,
    animal_id: input.animalId,
    occurred_at: eventOp.record.occurred_at,
    corrige_evento_id: eventOp.record.corrige_evento_id ?? null,
    payload: eventOp.record.payload ?? {},
    deleted_at: null,
    details: {
      tipo: detailOp.record.tipo,
      deleted_at: null,
      payload: detailOp.record.payload,
    },
  });

  return rebuildReproductiveProjection(history);
}

async function buildAnimalTaxonomyUpdateOp(
  input: BuildReproductionGestureInput,
  projection: ReproductiveProjection | null,
): Promise<OperationInput | null> {
  const animal = await db.state_animais.get(input.animalId);
  if (!animal) return null;

  let payload = animal.payload;

  if (input.data.tipo === "diagnostico") {
    if (projection?.status === "PRENHA" && !projection.inconsistency) {
      payload = buildAnimalTaxonomyFactsPayload(payload, {
        prenhez_confirmada: true,
        data_prevista_parto: projection.dpp,
      }, "reproduction_event");
    } else if (projection?.status === "VAZIA" && !projection.inconsistency) {
      payload = buildAnimalTaxonomyFactsPayload(payload, {
        prenhez_confirmada: false,
        data_prevista_parto: null,
      }, "reproduction_event");
    } else {
      return null;
    }
  }

  if (input.data.tipo === "parto") {
    if (!projection?.lastBirthDate || (projection.inconsistency && projection.inconsistency !== "PARTO_WITHOUT_EPISODE")) {
      return null;
    }
    payload = buildAnimalTaxonomyFactsPayload(payload, reproductiveTaxonomyPatch(projection), "reproduction_event");
  }

  if (input.data.tipo === "aborto") {
    if (!projection) return null;
    if (projection.status === "PRENHA") {
      payload = buildAnimalTaxonomyFactsPayload(payload, {
        prenhez_confirmada: true,
        data_prevista_parto: projection.dpp,
      }, "reproduction_event");
    } else if (projection.status === "SERVIDA") {
      payload = buildAnimalTaxonomyFactsPayload(payload, {
        prenhez_confirmada: null,
        data_prevista_parto: null,
      }, "reproduction_event");
    } else if (projection.status === "VAZIA") {
      payload = buildAnimalTaxonomyFactsPayload(payload, {
        prenhez_confirmada: false,
        data_prevista_parto: null,
      }, "reproduction_event");
    } else {
      return null;
    }
  }

  if (payload === animal.payload) {
    return null;
  }

  return {
    table: "animais",
    action: "UPDATE",
    record: {
      id: animal.id,
      payload,
    },
  };
}

export function buildReproductionGesture({
  fazendaId,
  animalId,
  eventId,
  corrigeEventoId = null,
  sourceTaskId = null,
  occurredAt = new Date().toISOString(),
  animalIdentificacao,
  loteId = null,
  paiId = null,
  maeEspecie = null,
  maeRaca = null,
  data,
}: BuildReproductionGestureInput): ReproductionGestureBuildResult {
  if (data.tipo === "parto" && data.detalhesNatimortos) {
    const outcomes = data.crias?.map(cria => cria.resultado) ?? data.resultadosCrias;
    const orders = data.detalhesNatimortos.map(detail => detail.ordem);
    if (!outcomes || new Set(orders).size !== orders.length || data.detalhesNatimortos.some(detail =>
      !Number.isInteger(detail.ordem) || detail.ordem < 1 || outcomes[detail.ordem - 1] !== "natimorto" ||
      (detail.sexo !== "F" && detail.sexo !== "M") ||
      (data.crias?.[detail.ordem - 1]?.sexo != null && data.crias[detail.ordem - 1].sexo !== detail.sexo)) ||
      data.crias?.some((cria, index) => cria.resultado === "natimorto" && cria.sexo != null &&
        !data.detalhesNatimortos!.some(detail => detail.ordem === index + 1 && detail.sexo === cria.sexo))) {
      throwReproIssues([{ code: "REPRO_STILLBORN_DETAIL_INVALID", field: "crias", message: "Confira os detalhes informados para os natimortos." }]);
    }
  }
  if ((data.tipo === "cobertura" || data.tipo === "IA") && !data.machoId) {
    throwReproIssues([
      {
        code: "REPRO_MALE_REQUIRED",
        field: "machoId",
        message: "Macho e obrigatorio para cobertura e IA.",
      },
    ]);
  }

  const built = buildEventGesture({
    dominio: "reproducao",
    fazendaId,
    eventId,
    animalId,
    occurredAt,
    sourceTaskId,
    corrigeEventoId,
    payload: corrigeEventoId
      ? {
          reproduction_correction: {
            schema_version: 1,
            nature: "correction",
            corrected_event_id: corrigeEventoId,
          },
          ...(data.dataOcorrencia && !data.horaOcorrencia ? { occurrence_precision: "day", occurrence_date: data.dataOcorrencia } : {}),
        }
      : data.dataOcorrencia && !data.horaOcorrencia ? { occurrence_precision: "day", occurrence_date: data.dataOcorrencia } : {},
    tipo: data.tipo,
    machoId: data.tipo === "aborto" ? null : data.machoId ?? paiId ?? null,
    observacoes: data.observacoes ?? "",
    payloadData: {
      schema_version: 1,
      ...(data.episodeEventoId
        ? { episode_evento_id: data.episodeEventoId }
        : {}),
      ...(data.episodeLinkMethod
        ? { episode_link_method: data.episodeLinkMethod }
        : {}),
      tecnica_livre: data.tecnicaLivre,
      reprodutor_tag: data.reprodutorTag,
      lote_semen: data.loteSemen,
      dose_semen_ref: data.doseSemenRef,
      resultado: data.resultadoDiagnostico,
      ...(data.dataPrevistaParto
        ? { data_prevista_parto: data.dataPrevistaParto }
        : {}),
      data_parto_real: data.dataParto,
      numero_crias: data.numeroCrias,
      ...(data.tipo === "parto" && (data.crias || data.resultadosCrias) ? { resultados_crias: data.crias?.map(cria => cria.resultado) ?? data.resultadosCrias } : {}),
      ...(data.tipo === "parto" && (data.detalhesNatimortos || data.crias?.some(cria => cria.resultado === "natimorto" && cria.sexo))
        ? { detalhes_natimortos: data.detalhesNatimortos ?? data.crias!.flatMap((cria, index) => cria.resultado === "natimorto" && cria.sexo ? [{ ordem: index + 1, sexo: cria.sexo }] : []) } : {}),
    },
  });

  const { calfIds, ops: calfOps, sanitarioAgendaV2 } = corrigeEventoId
    ? { calfIds: [], ops: [], sanitarioAgendaV2: [] }
    : buildGeneratedCalves(built.eventId, occurredAt, {
        animalId,
        animalIdentificacao,
        loteId,
        paiId,
        maeEspecie,
        maeRaca,
        data,
      });

  built.ops.push(...calfOps);
  return {
    ...built,
    calfIds,
    sanitarioAgendaV2,
  };
}

export async function prepareReproductionGesture(
  input: BuildReproductionGestureInput,
) {
  await requireTenantSensitiveAccess();
  input = await resolveCorrectionInput(input);
  if (input.data.tipo === "parto" && input.data.dataOcorrencia && input.data.dataParto && input.data.dataOcorrencia !== input.data.dataParto) {
    throwReproIssues([{ code: "REPRO_BIRTH_DATE_MISMATCH", field: "dataParto", message: "A data do parto deve coincidir com a data do manejo." }]);
  }
  if (input.data.tipo === "parto" && input.data.dataOcorrencia && !input.data.dataParto && !input.corrigeEventoId) {
    input = { ...input, data: { ...input.data, dataParto: input.data.dataOcorrencia } };
  }
  if (input.data.tipo === "parto" && input.data.dataParto && input.data.dataOcorrencia === undefined && !input.corrigeEventoId) {
    const existing = input.eventId ? await db.event_eventos.get(input.eventId) : undefined;
    const legacyReplay = existing?.fazenda_id === input.fazendaId && existing.animal_id === input.animalId &&
      existing.payload?.occurrence_precision == null;
    if (!legacyReplay) input = { ...input, data: { ...input.data, dataOcorrencia: input.data.dataParto } };
  }
  let occurredAt = input.occurredAt ?? new Date().toISOString();
  if (input.data.dataOcorrencia !== undefined) {
    const date = input.data.dataOcorrencia;
    const now = new Date();
    const today = reproductiveCivilDate(now);
    const animal = await db.state_animais.get(input.animalId);
    if (!isValidDateKey(date) || date > today || (animal?.data_nascimento && date < animal.data_nascimento)) {
      throwReproIssues([{ code: "REPRO_OCCURRENCE_DATE_INVALID", field: "dataOcorrencia", message: "Informe uma data valida, nao futura e posterior ao nascimento." }]);
    }
    const time = input.data.horaOcorrencia;
    const existing = input.eventId ? await db.event_eventos.get(input.eventId) : null;
    const previous = existing && existing.fazenda_id === input.fazendaId && existing.animal_id === input.animalId
      ? new Date(existing.occurred_at) : null;
    const previousDate = previous && !Number.isNaN(previous.getTime())
      ? reproductiveCivilDate(previous) : null;
    if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      throwReproIssues([{ code: "REPRO_OCCURRENCE_TIME_REQUIRED", field: "horaOcorrencia", message: "Informe o horario conhecido do manejo retrospectivo." }]);
    }
    if (time) {
      const instant = reproductiveLocalInstant(date, time);
      if (!instant || instant > now) {
        throwReproIssues([{ code: "REPRO_OCCURRENCE_TIME_INVALID", field: "horaOcorrencia", message: "Informe um horario valido que nao esteja no futuro." }]);
      }
      occurredAt = instant.toISOString();
    } else {
      // The timestamp is a storage representative only; the event payload marks day precision.
      const [year, month, day] = date.split("-").map(Number);
      const candidate = new Date(Date.UTC(year, month - 1, day, 15));
      occurredAt = existing && previousDate === date ? existing.occurred_at : candidate.toISOString();
    }
  }
  if (input.data.tipo === "diagnostico" && !input.data.episodeEventoId && input.data.episodeLinkMethod === "auto_last_open_service") {
    const history = await loadReproductiveHistory(input.fazendaId, input.animalId, input.eventId ?? "");
    const pending = pendingOccurrence(input, occurredAt);
    const ambiguous = history.some(event => addReproductiveDays(event.occurred_at, 0) === addReproductiveDays(occurredAt, 0) &&
      (pending.payload.occurrence_precision === "day" || event.payload?.occurrence_precision === "day" ||
        reproductiveInstantKey(event.occurred_at) === reproductiveInstantKey(occurredAt)));
    if (ambiguous) throwReproIssue("REPRO_EVENT_ORDER_AMBIGUOUS", "dataOcorrencia", "A ordem dos manejos no mesmo dia não pode ser determinada.");
    const projection = rebuildReproductiveProjection(history.filter(event => reproductiveEpisodeAfter(pending, event)));
    if (projection.inconsistency) throwReproIssue("REPRO_DIAGNOSIS_EPISODE_AMBIGUOUS", "episodeEventoId", "A historia reprodutiva nao permite vincular o diagnostico com seguranca.");
    if (projection.currentEpisodeId) input = { ...input, data: { ...input.data, episodeEventoId: projection.currentEpisodeId } };
  }
  const diagnostic = await validateDiagnosticEpisodeAndResolveDpp(
    input,
    occurredAt,
  );
  const partoContext = await resolvePartoContext(input, occurredAt);
  const abortoContext = await resolveAbortoContext(input, occurredAt);
  const expectedBirthDate = diagnostic
    ? diagnostic.expectedBirthDate
    : await resolveExpectedBirthDate({ ...input, occurredAt });

  const built = buildReproductionGesture({
    ...input,
    occurredAt,
    paiId: partoContext.paiId,
    maeEspecie: partoContext.maeEspecie ?? input.maeEspecie,
    maeRaca: partoContext.maeRaca,
    data: {
      ...input.data,
      ...(input.data.tipo === "diagnostico"
        ? { episodeLinkMethod: input.data.episodeLinkMethod ?? ("manual" as const) }
        : {}),
      ...(input.data.tipo === "parto"
        ? {
            episodeEventoId: partoContext.episodeEventoId,
            episodeLinkMethod: partoContext.episodeLinkMethod,
          }
        : {}),
      ...(input.data.tipo === "aborto"
        ? {
            machoId: null,
            episodeEventoId: abortoContext.episodeEventoId,
            episodeLinkMethod: abortoContext.episodeLinkMethod,
          }
        : {}),
      dataPrevistaParto:
        input.data.tipo === "diagnostico"
          ? expectedBirthDate ?? undefined
          : expectedBirthDate ?? input.data.dataPrevistaParto,
    },
  });
  if ((input.data.tipo === "cobertura" || input.data.tipo === "IA") &&
      !(input.eventId && await db.event_eventos.get(input.eventId))) {
    const history = await loadReproductiveHistory(input.fazendaId, input.animalId, built.eventId);
    const pending = pendingOccurrence(input, occurredAt);
    const overlapping = history.some(event =>
      addReproductiveDays(event.occurred_at, 0) === addReproductiveDays(occurredAt, 0) &&
      (pending.payload.occurrence_precision === "day" || event.payload?.occurrence_precision === "day" ||
       reproductiveInstantKey(event.occurred_at) === reproductiveInstantKey(occurredAt)));
    if (overlapping) {
      throwReproIssues([{ code: "REPRO_EVENT_ORDER_AMBIGUOUS", field: "dataOcorrencia", message: "A ordem dos manejos no mesmo dia não pode ser determinada." }]);
    }
    const before = rebuildReproductiveProjection(history.filter(event => reproductiveEpisodeAfter(pending, event)));
    if (before.inconsistency || before.status === "PRENHA") {
      throwReproIssues([{ code: "REPRO_SERVICE_DURING_PREGNANCY", field: "tipo", message: "A prenhez confirmada exige encerramento factual antes de um novo servico." }]);
    }
    const original = rebuildReproductiveProjection(history);
    const prospective = await rebuildProjectionWithPendingEvent(input, built);
    if (!original.inconsistency && prospective.inconsistency) {
      throwReproIssues([{ code: "REPRO_SERVICE_HISTORY_CONFLICT", field: "dataOcorrencia", message: "O servico conflita com fatos reprodutivos posteriores." }]);
    }
  }
  const projection =
    input.data.tipo === "diagnostico" ||
    input.data.tipo === "parto" ||
    input.data.tipo === "aborto"
    ? await rebuildProjectionWithPendingEvent(input, built)
    : null;
  const taxonomyUpdateOp = await buildAnimalTaxonomyUpdateOp(
    input,
    projection,
  );

  if (taxonomyUpdateOp) {
    built.ops.push(taxonomyUpdateOp);
  }

  return { ...built, projection };
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, canonicalize(entry)]),
  );
}

function sameCanonicalValue(left: unknown, right: unknown) {
  return JSON.stringify(canonicalize(left)) === JSON.stringify(canonicalize(right));
}

const INSTANT_TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)$/;

function parseInstantTimestamp(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = INSTANT_TIMESTAMP_PATTERN.exec(value);
  if (!match) return null;

  const [, yearText, monthText, dayText, hourText, minuteText, secondText] =
    match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (
    year < 1 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null;
  }

  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function sameInstantTimestamp(left: unknown, right: unknown) {
  const leftInstant = typeof left === "string" && parseInstantTimestamp(left) !== null ? reproductiveInstantKey(left) : null;
  const rightInstant = typeof right === "string" && parseInstantTimestamp(right) !== null ? reproductiveInstantKey(right) : null;
  return leftInstant !== null && rightInstant !== null && leftInstant === rightInstant;
}

function calfIdentity(record: Record<string, unknown>) {
  return {
    id: record.id,
    identificacao: record.identificacao,
    sexo: record.sexo,
    status: record.status,
    lote_id: record.lote_id,
    data_nascimento: record.data_nascimento,
    pai_id: record.pai_id,
    mae_id: record.mae_id,
    nome: record.nome,
    origem: record.origem,
    raca: record.raca,
    payload: record.payload,
  };
}

async function resolveExistingOperation(
  input: BuildReproductionGestureInput,
  built: Awaited<ReturnType<typeof prepareReproductionGesture>>,
) {
  if (!input.eventId) return null;
  const [event, detail] = await Promise.all([
    db.event_eventos.get(input.eventId),
    db.event_eventos_reproducao.get(input.eventId),
  ]);
  if (!event && !detail) return null;

  const eventOp = built.ops.find(
    (op) => op.table === "eventos" && op.record.id === input.eventId,
  );
  const detailOp = built.ops.find(
    (op) => op.table === "eventos_reproducao" && op.record.evento_id === input.eventId,
  );
  const sameEvent = Boolean(
    event &&
      eventOp &&
      event.fazenda_id === input.fazendaId &&
      event.animal_id === eventOp.record.animal_id &&
      sameInstantTimestamp(event.occurred_at, eventOp.record.occurred_at) &&
      event.source_task_id === eventOp.record.source_task_id &&
      event.corrige_evento_id === eventOp.record.corrige_evento_id &&
      event.observacoes === eventOp.record.observacoes &&
      sameCanonicalValue(event.payload, eventOp.record.payload),
  );
  const sameDetail = Boolean(
    detail &&
      detailOp &&
      detail.fazenda_id === input.fazendaId &&
      detail.tipo === detailOp.record.tipo &&
      detail.macho_id === detailOp.record.macho_id &&
      sameCanonicalValue(detail.payload, detailOp.record.payload),
  );

  if (!sameEvent || !sameDetail) {
    throwReproIssues([
      {
        code: "REPRO_OPERATION_IDENTITY_CONFLICT",
        field: "eventId",
        message: "A identidade da operacao ja existe com conteudo diferente.",
      },
    ]);
  }

  const expectedCalfOps = built.ops.filter(
    (op) =>
      op.table === "animais" &&
      op.action === "INSERT" &&
      getBirthEventId(op.record.payload) === built.eventId,
  );
  const persistedCalves = await db.state_animais.bulkGet(
    expectedCalfOps.map((op) => op.record.id),
  );
  const sameCalves = expectedCalfOps.every((op, index) => {
    const persisted = persistedCalves[index];
    const ordinal = Number(op.record.payload?.ordem_cria);
    const requestedSpecies = input.data.crias?.[ordinal - 1]?.especie;
    // Legacy clients omitted species; only an explicit request participates in replay identity.
    const sameRequestedSpecies = requestedSpecies === undefined || persisted?.especie === requestedSpecies;
    return Boolean(
      persisted &&
        persisted.fazenda_id === input.fazendaId &&
        sameRequestedSpecies &&
        sameCanonicalValue(calfIdentity(persisted), calfIdentity(op.record)),
    );
  });
  if (!sameCalves) {
    throwReproIssues([
      {
        code: "REPRO_OPERATION_IDENTITY_CONFLICT",
        field: "eventId",
        message: "A identidade do parto ja existe com crias diferentes.",
      },
    ]);
  }

  if (!event?.client_tx_id) {
    throwReproIssues([
      {
        code: "REPRO_OPERATION_QUEUE_INCONSISTENT",
        field: "eventId",
        message: "O fato existe sem a identidade da transacao local.",
      },
    ]);
  }

  return {
    txId: event.client_tx_id,
    calfIds: persistedCalves
      .filter(
        (calf): calf is NonNullable<(typeof persistedCalves)[number]> =>
          Boolean(calf),
      )
      .map((calf) => calf.id),
  };
}

export async function registerReproductionGesture(
  input: BuildReproductionGestureInput,
  options: { validateContext?: () => void } = {},
) {
  options.validateContext?.();
  await requireTenantSensitiveAccess();
  const built = await prepareReproductionGesture(input);
  const existing = await resolveExistingOperation(input, built);
  options.validateContext?.();
  if (existing) {
    return {
      txId: existing.txId,
      eventId: built.eventId,
      calfIds: existing.calfIds,
      projection: built.projection,
    };
  }
  let enqueueSanitarioAgendaV2 = false;
  try {
    enqueueSanitarioAgendaV2 = await canEnqueueBirthSanitaryAgendaV2(input.fazendaId);
  } catch {
    enqueueSanitarioAgendaV2 = false;
  }
  const txId = await createGesture(input.fazendaId, built.ops, {
    validateContext: options.validateContext,
    sanitarioAgendaV2: built.sanitarioAgendaV2,
    enqueueSanitarioAgendaV2,
  });

  return {
    txId,
    eventId: built.eventId,
    calfIds: built.calfIds,
    projection: built.projection,
  };
}
