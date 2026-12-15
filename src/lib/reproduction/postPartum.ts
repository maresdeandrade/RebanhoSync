import { buildEventGesture } from "@/lib/events/buildEventGesture";
import type { FarmWeightUnit } from "@/lib/farms/measurementConfig";
import { formatWeightInput, parseWeightInput } from "@/lib/format/weight";
import { reproductiveCivilDate, reproductiveLocalInstant } from "./status";
import type { AgendaItem, Animal, OperationInput, SanitarioAgendaCreateDraftV2 } from "@/lib/offline/types";
import {
  buildCalfJourneyAgendaOps,
  type CalfJourneyExistingAgendaItem,
} from "@/lib/reproduction/calfJourney";
import {
  getAnimalPayloadRecord,
  getBirthEventId,
  getNeonatalSetup,
  type NeonatalSetup,
} from "@/lib/reproduction/neonatal";

export interface PostPartumCalfDraft {
  calfId: string;
  identificacao: string;
  nome: string;
  loteId: string | null;
  pesoKg: string;
  weightOccurrenceDate?: string;
  lotOccurrenceDate?: string;
  curaUmbigo: boolean;
}

export interface BuildPostPartumOpsInput {
  fazendaId: string;
  weightUnit?: FarmWeightUnit;
  mother: Pick<Animal, "id" | "identificacao">;
  calves: Pick<
    Animal,
    | "id"
    | "identificacao"
    | "nome"
    | "lote_id"
    | "pai_id"
    | "payload"
    | "data_nascimento"
  >[];
  drafts: PostPartumCalfDraft[];
  occurredAt?: string;
  /** The factual weight command owns its projection; other chart fields remain independent. */
  deferInitialWeightProjection?: boolean;
  birthEventId?: string | null;
  existingAgendaItems?: CalfJourneyExistingAgendaItem[];
}

interface PostPartumBuildResult {
  ops: OperationInput[];
  sanitarioAgendaV2: SanitarioAgendaCreateDraftV2[];
  weighedCount: number;
  umbigoCount: number;
  agendaCount: number;
}

function initialWeightFields(setup: NeonatalSetup, pesoKg: number | null, occurredAt: string) {
  return {
    initial_weight_kg: pesoKg !== null ? pesoKg : (setup.initial_weight_kg ?? null),
    initial_weight_recorded_at: pesoKg !== null ? occurredAt : (setup.initial_weight_recorded_at ?? null),
  };
}

function getNewInitialWeight(setup: NeonatalSetup, pesoKg: number | null, weightUnit: FarmWeightUnit) {
  const recordedWeightKg = setup.initial_weight_kg;
  const hasRecordedInitialWeight =
    typeof recordedWeightKg === "number" ||
    Boolean(setup.initial_weight_recorded_at);
  if (
    hasRecordedInitialWeight && pesoKg !== null &&
    (typeof recordedWeightKg !== "number" ||
      formatWeightInput(recordedWeightKg, weightUnit) !==
        formatWeightInput(pesoKg, weightUnit))
  ) {
    throw new Error("POSTPARTUM_INITIAL_WEIGHT_CORRECTION_REQUIRED");
  }
  return hasRecordedInitialWeight ? null : pesoKg;
}

export function buildPostPartumOps({
  fazendaId,
  weightUnit = "kg",
  mother,
  calves,
  drafts,
  occurredAt = new Date().toISOString(),
  deferInitialWeightProjection = false,
  birthEventId = null,
  existingAgendaItems = [],
}: BuildPostPartumOpsInput): PostPartumBuildResult {
  const calfMap = new Map(calves.map((calf) => [calf.id, calf]));
  const ops: OperationInput[] = [];
  const sanitarioAgendaV2: SanitarioAgendaCreateDraftV2[] = [];
  let weighedCount = 0;
  const umbigoCount = 0;
  let agendaCount = 0;

  for (const draft of drafts) {
    const calf = calfMap.get(draft.calfId);
    if (!calf) continue;

    const currentPayload = getAnimalPayloadRecord(calf.payload);
    const currentNeonatalSetup = getNeonatalSetup(calf.payload) ?? {};
    const currentBirthEventId = getBirthEventId(calf.payload);
    const pesoKg = parseWeightInput(draft.pesoKg, weightUnit);
    // Reopening the initial chart is not a new measurement. The persisted
    // neonatal snapshot is re-read inside registerPostPartumGesture's Dexie tx.
    const newWeightKg = getNewInitialWeight(currentNeonatalSetup, pesoKg, weightUnit);
    const chartSetup = { ...currentNeonatalSetup };
    if (deferInitialWeightProjection) {
      delete chartSetup.initial_weight_kg;
      delete chartSetup.initial_weight_recorded_at;
      delete chartSetup.initial_weight_event_id;
    }

    const loteChanged = draft.loteId !== calf.lote_id;
    const animalUpdateRecord: Record<string, unknown> = {
      id: calf.id,
      identificacao: draft.identificacao.trim() || calf.identificacao,
      nome: draft.nome.trim() || null,
      payload: {
        ...currentPayload,
        neonatal_setup: {
          ...chartSetup,
          completed_at: currentNeonatalSetup.completed_at ?? occurredAt,
          birth_event_id: birthEventId ?? currentBirthEventId,
          mother_id: mother.id,
          father_id: calf.pai_id ?? null,
          initial_lote_id: draft.loteId,
          ...(deferInitialWeightProjection ? {} : initialWeightFields(currentNeonatalSetup, newWeightKg, occurredAt)),
        },
      },
    };

    if (loteChanged) {
      const day = draft.lotOccurrenceDate || undefined;
      const instant = day ? reproductiveLocalInstant(day, "12:00") : null;
      if (day && (!instant || !calf.data_nascimento || day < calf.data_nascimento || day > reproductiveCivilDate(new Date(occurredAt))))
        throw new Error("Informe uma data de movimentação válida entre o nascimento e o registro.");
      const movEvent = buildEventGesture({
        dominio: "movimentacao",
        fazendaId,
        animalId: calf.id,
        loteId: calf.lote_id,
        occurredAt: instant?.toISOString() ?? occurredAt,
        fromLoteId: calf.lote_id,
        toLoteId: draft.loteId,
        observacoes: `Movimentacao inicial (pos-parto da matriz ${mother.identificacao})`,
        payload: day ? { journey: "cria", milestone_key: "lote_inicial", occurrence_precision: "day", occurrence_date: day,
          client_recorded_at: occurredAt } : undefined,
      });
      ops.push(...movEvent.ops);
    }

    ops.push({
      table: "animais",
      action: "UPDATE",
      record: animalUpdateRecord,
    });

    if (newWeightKg !== null) {
      const date = draft.weightOccurrenceDate || undefined;
      const representative = date ? reproductiveLocalInstant(date, "12:00") : null;
      if (date && (!representative || !calf.data_nascimento || date < calf.data_nascimento || date > reproductiveCivilDate(new Date(occurredAt))))
        throw new Error("Informe uma data de pesagem válida entre o nascimento e o registro.");
      const built = buildEventGesture({
        dominio: "pesagem",
        fazendaId,
        animalId: calf.id,
        loteId: date ? null : draft.loteId,
        occurredAt: representative?.toISOString() ?? occurredAt,
        observacoes: `Pesagem neonatal apos parto da matriz ${mother.identificacao}`,
        pesoKg: newWeightKg,
        payload: {
          fase: "neonatal",
          ...(date ? { occurrence_precision: "day", occurrence_date: date } : {}),
          birth_event_id: birthEventId ?? currentBirthEventId,
          mother_id: mother.id,
          father_id: calf.pai_id,
        },
      });

      ops.push(...built.ops);
      weighedCount += 1;
    }

    // Sanitary facts belong to the Central's canonical executor, including old callers
    // still submitting curaUmbigo. Saving the initial chart never executes a cycle.

    const agendaBuild = buildCalfJourneyAgendaOps({
      fazendaId,
      calf: {
        ...calf,
        payload: {
          ...currentPayload,
          neonatal_setup: {
            ...currentNeonatalSetup,
          },
        },
      },
      mother,
      existingAgendaItems,
    });
    ops.push(...agendaBuild.ops);
    sanitarioAgendaV2.push(...agendaBuild.sanitarioAgendaV2);
    agendaCount += agendaBuild.createdCount;
  }

  return {
    ops,
    sanitarioAgendaV2,
    weighedCount,
    umbigoCount,
    agendaCount,
  };
}
