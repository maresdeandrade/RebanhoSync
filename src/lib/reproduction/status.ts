import type { ReproTipoEnum } from "@/lib/offline/types";
import { isPayloadV1, PUERPERIO_DAYS, type ReproStatus } from "./types";
import type { ReproEventJoined } from "./selectors";

export type { ReproStatus };

export function reproductiveCivilDate(value: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(value);
}

export function reproductiveLocalInstant(date: string, time: string): Date | null {
  if (!isDateKey(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  const intended = Date.UTC(year, month - 1, day, hour, minute);
  const formatter = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const localParts = (millis: number) => Object.fromEntries(formatter.formatToParts(new Date(millis)).map(part => [part.type, part.value]));
  let candidate = intended;
  for (let i = 0; i < 3; i++) {
    const parts = localParts(candidate);
    const observed = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
    candidate += intended - observed;
  }
  const matches = (millis: number) => {
    const parts = localParts(millis);
    return Number(parts.year) === year && Number(parts.month) === month && Number(parts.day) === day && Number(parts.hour) === hour && Number(parts.minute) === minute;
  };
  if (!matches(candidate) || matches(candidate - 3_600_000) || matches(candidate + 3_600_000)) return null;
  return new Date(candidate);
}

export function reproductiveInstantKey(value: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}(?::?\d{2})?)$/.exec(value);
  if (match) {
    if (!isDateKey(match[1])) return null;
    const zone = match[4] === "Z" ? "Z" : match[4].length === 3 ? `${match[4]}:00` : match[4].length === 5 ? `${match[4].slice(0, 3)}:${match[4].slice(3)}` : match[4];
    const seconds = Date.parse(`${match[1]}T${match[2]}${zone}`);
    return Number.isFinite(seconds) ? `${new Date(seconds).toISOString().slice(0, 19)}.${(match[3] ?? "").padEnd(9, "0")}Z` : null;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(value) && isDateKey(value)) return `${value}T00:00:00.000000000Z`;
  return null;
}

type LegacyDiagnosticPayload = {
  diagnostico_resultado?: unknown;
};

export type ReproductiveDppOrigin = "explicit" | "service_plus_283_days";
export type ReproductiveProjectionInconsistency =
  | "SERVICE_DURING_PREGNANCY"
  | "AMBIGUOUS_EVENT_ORDER"
  | "DIAGNOSIS_RESULT_INVALID"
  | "EPISODE_NOT_FOUND"
  | "EPISODE_ANIMAL_MISMATCH"
  | "EPISODE_FARM_MISMATCH"
  | "EPISODE_TYPE_INVALID"
  | "EPISODE_AFTER_DIAGNOSIS"
  | "EPISODE_NOT_CURRENT"
  | "PARTO_WITHOUT_EPISODE"
  | "PARTO_EPISODE_AFTER_BIRTH"
  | "ABORTO_WITHOUT_EPISODE"
  | "ABORTO_EPISODE_AFTER_LOSS"
  | "CORRECTION_CHAIN_BRANCH"
  | "CORRECTION_CHAIN_CYCLE"
  | "CORRECTION_CHAIN_INVALID"
  | "DPP_INVALID";

export interface ReproductiveProjectionEvent {
  id: string;
  fazenda_id: string;
  animal_id: string | null;
  occurred_at: string;
  corrige_evento_id?: string | null;
  payload?: Record<string, unknown>;
  deleted_at: string | null;
  details?: {
    tipo: ReproTipoEnum;
    payload: unknown;
    deleted_at?: string | null;
  };
}

const CORRECTABLE_TYPES = new Set<ReproTipoEnum>([
  "diagnostico",
  "parto",
  "aborto",
]);

function isReproductiveCorrection(event: ReproductiveProjectionEvent) {
  const value = event.payload?.reproduction_correction;
  return Boolean(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      (value as Record<string, unknown>).nature === "correction",
  );
}

export function resolveEffectiveHistory(events: ReproductiveProjectionEvent[]) {
  const active = events.filter(
    (event) => !event.deleted_at && event.details && !event.details.deleted_at,
  );
  const byId = new Map(active.map((event) => [event.id, event]));
  const children = new Map<string, ReproductiveProjectionEvent[]>();
  const invalidNodes = new Set<string>();
  const allActiveById = new Map(events.filter(event => !event.deleted_at).map(event => [event.id, event]));
  for (const event of allActiveById.values()) {
    if (event.details && !event.details.deleted_at) continue;
    let ancestor: ReproductiveProjectionEvent | undefined = event;
    const seen = new Set<string>();
    while (ancestor && !seen.has(ancestor.id)) {
      seen.add(ancestor.id);
      invalidNodes.add(ancestor.id);
      ancestor = ancestor.corrige_evento_id ? allActiveById.get(ancestor.corrige_evento_id) : undefined;
    }
  }
  let inconsistency: ReproductiveProjectionInconsistency | null = null;

  for (const event of active) {
    const correctedId = event.corrige_evento_id;
    if (!correctedId) continue;
    const corrected = byId.get(correctedId);
    if (
      !corrected ||
      !isReproductiveCorrection(event) ||
      corrected.fazenda_id !== event.fazenda_id ||
      corrected.animal_id !== event.animal_id ||
      !CORRECTABLE_TYPES.has(corrected.details!.tipo) ||
      corrected.details!.tipo !== event.details!.tipo
    ) {
      inconsistency = "CORRECTION_CHAIN_INVALID";
      invalidNodes.add(event.id);
      if (corrected) invalidNodes.add(corrected.id);
      continue;
    }
    const directChildren = children.get(correctedId) ?? [];
    directChildren.push(event);
    children.set(correctedId, directChildren);
  }

  for (const event of active) {
    const visited = new Set<string>();
    let current: ReproductiveProjectionEvent | undefined = event;
    while (current?.corrige_evento_id) {
      if (visited.has(current.id)) {
        inconsistency = "CORRECTION_CHAIN_CYCLE";
        break;
      }
      visited.add(current.id);
      current = byId.get(current.corrige_evento_id);
    }
  }

  const roots = active.filter((event) => !event.corrige_evento_id);
  const effective: ReproductiveProjectionEvent[] = [];
  const safeEvents: ReproductiveProjectionEvent[] = [];
  for (const root of roots) {
    let current = root;
    const visited = new Set([root.id]);
    let validChain = !invalidNodes.has(root.id);
    while (true) {
      const directChildren = children.get(current.id) ?? [];
      if (directChildren.length > 1) {
        inconsistency = "CORRECTION_CHAIN_BRANCH";
        validChain = false;
        break;
      }
      const child = directChildren[0];
      if (!child) break;
      if (visited.has(child.id)) {
        inconsistency = "CORRECTION_CHAIN_CYCLE";
        validChain = false;
        break;
      }
      visited.add(child.id);
      if (invalidNodes.has(child.id)) validChain = false;
      current = child;
    }
    effective.push(current);
    if (validChain) safeEvents.push(current);
  }

  const reachable = new Set<string>();
  for (const root of roots) {
    const pending = [root];
    while (pending.length) {
      const current = pending.pop()!;
      if (reachable.has(current.id)) continue;
      reachable.add(current.id);
      pending.push(...(children.get(current.id) ?? []));
    }
  }
  if (active.some((event) => !reachable.has(event.id))) {
    inconsistency ??= "CORRECTION_CHAIN_INVALID";
  }

  return { events: effective, safeEvents, inconsistency };
}

export interface ReproductiveProjection {
  status: ReproStatus;
  currentEpisodeId: string | null;
  lastDiagnosisEventId: string | null;
  diagnosedEpisodeId: string | null;
  dpp: string | null;
  dppOrigin: ReproductiveDppOrigin | null;
  lastBirthDate: string | null;
  lastLossDate: string | null;
  inconsistency: ReproductiveProjectionInconsistency | null;
  definingEventId: string | null;
  definingEventDate: string | null;
  definingEventType: ReproTipoEnum | null;
}

/** Fatos derivados do histórico efetivo, sem presumir cuidados ou lactação. */
export function reproductiveTaxonomyPatch(projection: ReproductiveProjection) {
  return {
    prenhez_confirmada: projection.status === "PRENHA" ? true : projection.status === "SERVIDA" ? null : false,
    data_prevista_parto: projection.status === "PRENHA" ? projection.dpp : null,
    ...(projection.lastBirthDate ? { data_ultimo_parto: projection.lastBirthDate } : {}),
  };
}

export interface AnimalReproStatus {
  status: ReproStatus;
  inconsistency?: ReproductiveProjectionInconsistency | null;
  lastEventDate: string | null;
  lastEventType: ReproTipoEnum | null;
  daysSinceEvent: number | null;
  predictionDate: string | null;
}

function isDateKey(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

export function addReproductiveDays(value: string, days: number): string | null {
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return null;
  const civil = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : reproductiveCivilDate(instant);
  const parsed = new Date(`${civil}T00:00:00.000Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

function occurrenceDay(event: Pick<ReproductiveProjectionEvent, "occurred_at" | "payload">): string | null {
  const stored = event.payload?.occurrence_date;
  if (event.payload?.occurrence_precision === "day") {
    return isDateKey(stored) && addReproductiveDays(event.occurred_at, 0) === stored ? stored : null;
  }
  if (event.payload?.occurrence_precision != null) return null;
  return addReproductiveDays(event.occurred_at, 0);
}

export function reproductiveEpisodeAfter(left: Pick<ReproductiveProjectionEvent, "occurred_at" | "payload">, right: Pick<ReproductiveProjectionEvent, "occurred_at" | "payload">): boolean {
  const leftDay = occurrenceDay(left);
  const rightDay = occurrenceDay(right);
  if (!leftDay || !rightDay || !reproductiveInstantKey(left.occurred_at) || !reproductiveInstantKey(right.occurred_at)) return true;
  if (leftDay && rightDay && leftDay !== rightDay) return leftDay > rightDay;
  if (left.payload?.occurrence_precision === "day" || right.payload?.occurrence_precision === "day") return false;
  return reproductiveInstantKey(left.occurred_at)! > reproductiveInstantKey(right.occurred_at)!;
}

function getDiagnosticResult(payload: unknown) {
  if (isPayloadV1(payload)) return payload.resultado ?? null;
  const legacy = payload as LegacyDiagnosticPayload;
  return legacy?.diagnostico_resultado ?? null;
}

function getEpisodeId(payload: unknown) {
  if (!isPayloadV1(payload)) return null;
  return payload.episode_evento_id ?? null;
}

function getExplicitDpp(payload: unknown) {
  if (!isPayloadV1(payload)) return null;
  return payload.data_prevista_parto ?? null;
}

function getBirthDate(payload: unknown, occurredAt: string) {
  if (isPayloadV1(payload) && isDateKey(payload.data_parto_real)) {
    return payload.data_parto_real;
  }
  return occurredAt.slice(0, 10);
}

function baseProjection(): ReproductiveProjection {
  return {
    status: "VAZIA",
    currentEpisodeId: null,
    lastDiagnosisEventId: null,
    diagnosedEpisodeId: null,
    dpp: null,
    dppOrigin: null,
    lastBirthDate: null,
    lastLossDate: null,
    inconsistency: null,
    definingEventId: null,
    definingEventDate: null,
    definingEventType: null,
  };
}

function defineFromEvent(
  projection: ReproductiveProjection,
  event: ReproductiveProjectionEvent,
) {
  projection.definingEventId = event.id;
  projection.definingEventDate = event.occurred_at;
  projection.definingEventType = event.details?.tipo ?? null;
}

/**
 * Rebuilds current reproductive state exclusively from factual event history.
 * Animal payload/taxonomy facts are deliberately not accepted as input.
 */
export function rebuildReproductiveProjection(
  events: ReproductiveProjectionEvent[],
): ReproductiveProjection {
  const effectiveHistory = resolveEffectiveHistory(events);
  const sorted = [...effectiveHistory.events].sort((left, right) => (occurrenceDay(left) ?? "").localeCompare(occurrenceDay(right) ?? "") || (reproductiveInstantKey(left.occurred_at) ?? "").localeCompare(reproductiveInstantKey(right.occurred_at) ?? ""));
  const history: ReproductiveProjectionEvent[] = [];
  let ambiguous = sorted.some(event => !reproductiveInstantKey(event.occurred_at) || !occurrenceDay(event));
  if (ambiguous) sorted.length = 0;
  for (let index = 0; index < sorted.length;) {
    let dayEnd = index + 1;
    while (dayEnd < sorted.length && occurrenceDay(sorted[dayEnd]) === occurrenceDay(sorted[index])) dayEnd++;
    const dayHasUnknownTime = sorted.slice(index, dayEnd).some(event => event.payload?.occurrence_precision === "day");
    let end = dayHasUnknownTime ? dayEnd : index + 1;
    while (!dayHasUnknownTime && end < dayEnd && reproductiveInstantKey(sorted[end].occurred_at) === reproductiveInstantKey(sorted[index].occurred_at)) end++;
    const group = sorted.slice(index, end);
    while (group.length) {
      const ready = group.filter(event => !group.some(other => other.id !== event.id && (
        getEpisodeId(event.details?.payload) === other.id ||
        (event.payload?.occurrence_precision !== "day" && other.payload?.occurrence_precision !== "day" &&
          reproductiveInstantKey(other.occurred_at)! < reproductiveInstantKey(event.occurred_at)!)
      )));
      if (ready.length !== 1) { ambiguous = true; break; }
      history.push(ready[0]);
      group.splice(group.indexOf(ready[0]), 1);
    }
    if (ambiguous) break;
    index = end;
  }
  const byId = new Map(history.map((event) => [event.id, event]));
  const projection = baseProjection();
  let conflictingService = false;
  let invalidChronology = false;

  for (const event of history) {
    const type = event.details?.tipo;
    if (!type) continue;

    if (type === "cobertura" || type === "IA") {
      if (projection.status === "PRENHA") {
        conflictingService = true;
        projection.inconsistency = "SERVICE_DURING_PREGNANCY";
        continue;
      }
      projection.status = "SERVIDA";
      projection.currentEpisodeId = event.id;
      projection.lastDiagnosisEventId = null;
      projection.diagnosedEpisodeId = null;
      projection.dpp = null;
      projection.dppOrigin = null;
      projection.inconsistency = null;
      defineFromEvent(projection, event);
      continue;
    }

    if (type === "diagnostico") {
      const result = getDiagnosticResult(event.details.payload);
      const episodeId = getEpisodeId(event.details.payload);
      const episode = episodeId ? byId.get(episodeId) : null;
      projection.lastDiagnosisEventId = event.id;
      projection.diagnosedEpisodeId = episodeId;

      if (result !== "positivo" && result !== "negativo") {
        projection.inconsistency = "DIAGNOSIS_RESULT_INVALID";
        defineFromEvent(projection, event);
        continue;
      }
      if (!episode) {
        projection.inconsistency = "EPISODE_NOT_FOUND";
        defineFromEvent(projection, event);
        continue;
      }
      if (episode.fazenda_id !== event.fazenda_id) {
        projection.inconsistency = "EPISODE_FARM_MISMATCH";
        defineFromEvent(projection, event);
        continue;
      }
      if (episode.animal_id !== event.animal_id) {
        projection.inconsistency = "EPISODE_ANIMAL_MISMATCH";
        defineFromEvent(projection, event);
        continue;
      }
      if (
        episode.details?.tipo !== "cobertura" &&
        episode.details?.tipo !== "IA"
      ) {
        projection.inconsistency = "EPISODE_TYPE_INVALID";
        defineFromEvent(projection, event);
        continue;
      }
      if (reproductiveEpisodeAfter(episode, event)) {
        invalidChronology = true;
        projection.inconsistency = "EPISODE_AFTER_DIAGNOSIS";
        defineFromEvent(projection, event);
        continue;
      }
      if (projection.currentEpisodeId !== episode.id) {
        projection.inconsistency = "EPISODE_NOT_CURRENT";
        continue;
      }

      projection.inconsistency = null;
      defineFromEvent(projection, event);
      if (result === "negativo") {
        projection.status = "VAZIA";
        projection.currentEpisodeId = null;
        projection.dpp = null;
        projection.dppOrigin = null;
        continue;
      }

      projection.status = "PRENHA";
      projection.currentEpisodeId = episode.id;
      const explicitDpp = getExplicitDpp(event.details.payload);
      if (explicitDpp !== null) {
        if (!isDateKey(explicitDpp)) {
          projection.dpp = null;
          projection.dppOrigin = null;
          projection.inconsistency = "DPP_INVALID";
          continue;
        }
        projection.dpp = explicitDpp;
        projection.dppOrigin = "explicit";
      } else {
        projection.dpp = addReproductiveDays(episode.occurred_at, 283);
        projection.dppOrigin = projection.dpp
          ? "service_plus_283_days"
          : null;
      }
      continue;
    }

    if (type === "parto") {
      const episodeId = getEpisodeId(event.details.payload);
      const episode = episodeId ? byId.get(episodeId) : null;
      const activeEpisodeId = projection.currentEpisodeId;
      let inconsistency: ReproductiveProjectionInconsistency | null = null;

      if (!episodeId) {
        inconsistency = "PARTO_WITHOUT_EPISODE";
      } else if (!episode) {
        inconsistency = "EPISODE_NOT_FOUND";
      } else if (episode.fazenda_id !== event.fazenda_id) {
        inconsistency = "EPISODE_FARM_MISMATCH";
      } else if (episode.animal_id !== event.animal_id) {
        inconsistency = "EPISODE_ANIMAL_MISMATCH";
      } else if (
        episode.details?.tipo !== "cobertura" &&
        episode.details?.tipo !== "IA"
      ) {
        inconsistency = "EPISODE_TYPE_INVALID";
      } else if (reproductiveEpisodeAfter(episode, event)) {
        inconsistency = "PARTO_EPISODE_AFTER_BIRTH";
      } else if (activeEpisodeId !== episode.id) {
        inconsistency = "EPISODE_NOT_CURRENT";
      }

      projection.status = "PARIDA_PUERPERIO";
      projection.currentEpisodeId = null;
      projection.dpp = null;
      projection.dppOrigin = null;
      projection.lastBirthDate = getBirthDate(
        event.details.payload,
        event.occurred_at,
      );
      projection.inconsistency = inconsistency;
      defineFromEvent(projection, event);
      continue;
    }

    if (type === "aborto") {
      const episodeId = getEpisodeId(event.details.payload);
      const episode = episodeId ? byId.get(episodeId) : null;
      const activeEpisodeId = projection.currentEpisodeId;
      let inconsistency: ReproductiveProjectionInconsistency | null = null;

      if (!episodeId) {
        inconsistency = "ABORTO_WITHOUT_EPISODE";
      } else if (!episode) {
        inconsistency = "EPISODE_NOT_FOUND";
      } else if (episode.fazenda_id !== event.fazenda_id) {
        inconsistency = "EPISODE_FARM_MISMATCH";
      } else if (episode.animal_id !== event.animal_id) {
        inconsistency = "EPISODE_ANIMAL_MISMATCH";
      } else if (
        episode.details?.tipo !== "cobertura" &&
        episode.details?.tipo !== "IA"
      ) {
        inconsistency = "EPISODE_TYPE_INVALID";
      } else if (reproductiveEpisodeAfter(episode, event)) {
        inconsistency = "ABORTO_EPISODE_AFTER_LOSS";
      } else if (activeEpisodeId !== episode.id) {
        inconsistency = "EPISODE_NOT_CURRENT";
      }

      projection.lastLossDate = event.occurred_at.slice(0, 10);
      if (inconsistency && activeEpisodeId) {
        projection.inconsistency = inconsistency;
        continue;
      }
      projection.status = "VAZIA";
      projection.currentEpisodeId = null;
      projection.dpp = null;
      projection.dppOrigin = null;
      projection.inconsistency = inconsistency;
      defineFromEvent(projection, event);
    }
  }

  if (ambiguous) {
    projection.inconsistency = "AMBIGUOUS_EVENT_ORDER";
  } else if (conflictingService) {
    projection.inconsistency = "SERVICE_DURING_PREGNANCY";
  } else if (invalidChronology) {
    projection.inconsistency = "EPISODE_AFTER_DIAGNOSIS";
  } else if (effectiveHistory.inconsistency) {
    projection.inconsistency = effectiveHistory.inconsistency;
  }
  return projection;
}

export function computeReproStatus(
  events: ReproEventJoined[],
  now = new Date(),
): AnimalReproStatus {
  const projection = rebuildReproductiveProjection(events);
  const definingEvent = projection.definingEventId
    ? events.find((event) => event.id === projection.definingEventId) ?? null
    : null;
  const eventDate = definingEvent ? new Date(definingEvent.occurred_at) : null;
  const daysSinceEvent =
    eventDate && !Number.isNaN(eventDate.getTime())
      ? Math.max(
          0,
          Math.floor((now.getTime() - eventDate.getTime()) / 86_400_000),
        )
      : null;
  let status = projection.status;
  let predictionDate = projection.dpp;

  if (status === "PARIDA_PUERPERIO" && eventDate) {
    if ((daysSinceEvent ?? 0) > PUERPERIO_DAYS) {
      status = "PARIDA_ABERTA";
      predictionDate = null;
    } else {
      predictionDate = addReproductiveDays(definingEvent!.occurred_at, 210);
    }
  } else if (status === "SERVIDA" && definingEvent) {
    predictionDate = addReproductiveDays(definingEvent.occurred_at, 30);
  }

  return {
    status,
    inconsistency: projection.inconsistency,
    lastEventDate: definingEvent?.occurred_at ?? null,
    lastEventType: definingEvent?.details?.tipo ?? null,
    daysSinceEvent,
    predictionDate,
  };
}
