import { createGesture } from "@/lib/offline/ops";
import type { OperationInput, SanitarioAgendaCreateDraftV2 } from "@/lib/offline/types";
import { canEnqueueBirthSanitaryAgendaV2 } from "@/lib/sanitario/agenda/sanitaryPlanningSyncV2";

type CreateGestureFn = typeof createGesture;

export async function runRegistrarFinalizeGestureEffect(input: {
  fazendaId: string;
  ops: OperationInput[];
  sanitarioAgendaV2?: SanitarioAgendaCreateDraftV2[];
  createGestureFn?: CreateGestureFn;
}) {
  const createGestureFn = input.createGestureFn ?? createGesture;
  if (!input.sanitarioAgendaV2?.length) return await createGestureFn(input.fazendaId, input.ops);
  let enqueueSanitarioAgendaV2 = false;
  try { enqueueSanitarioAgendaV2 = await canEnqueueBirthSanitaryAgendaV2(input.fazendaId); } catch { /* unavailable configuration remains local */ }
  return await createGestureFn(input.fazendaId, input.ops, { sanitarioAgendaV2: input.sanitarioAgendaV2, enqueueSanitarioAgendaV2 });
}
