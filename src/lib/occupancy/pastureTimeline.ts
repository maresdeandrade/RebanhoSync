import type { Evento, EventoMovimentacao } from "@/lib/offline/types";
import { selectHistoricalPastureOccupancy } from "./historicalPastureOccupancy";

export function selectPastureTimelineEvents({ events, movementDetails, fazendaId, pastoId, referenceDate, evaluationEventIds = [] }: {
  events: readonly Evento[];
  movementDetails: readonly EventoMovimentacao[];
  fazendaId: string;
  pastoId: string;
  referenceDate: string;
  evaluationEventIds?: readonly string[];
}): Evento[] {
  const animalIds = [...new Set(events.map((event) => event.animal_id).filter((id): id is string => Boolean(id)))];
  const occupancy = new Map(animalIds.map((animalId) => [animalId, selectHistoricalPastureOccupancy({ animalId, fazendaId, referenceDate, events, movementDetails })]));
  const reference = Date.parse(referenceDate);
  return events.filter((event) => {
    if (event.fazenda_id !== fazendaId || event.deleted_at) return false;
    const direct = event.dominio === "movimentacao" && movementDetails.some((move) => move.evento_id === event.id && move.fazenda_id === fazendaId && !move.deleted_at && (move.from_pasto_id === pastoId || move.to_pasto_id === pastoId));
    if (direct || evaluationEventIds.includes(event.id)) return true;
    const time = Date.parse(event.occurred_at);
    const history = event.animal_id ? occupancy.get(event.animal_id) : undefined;
    return Boolean(history && history.status !== "CONFLICT" && Number.isFinite(time) && time <= reference && history.intervals.some((period) => {
      const start = period.enteredAt ? Date.parse(period.enteredAt) : NaN;
      const end = period.leftAt ? Date.parse(period.leftAt) : null;
      return period.pastoId === pastoId && period.startBoundary === "KNOWN" && period.endBoundary !== "RIGHT_BOUND_UNKNOWN" && Number.isFinite(start) && time >= start && (end === null || (Number.isFinite(end) && time < end));
    }));
  });
}
