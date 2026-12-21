import type { Operation } from "./rules.ts";
import type { ObitoAgendaOperation } from "./obito-agenda.ts";
import type { SanitarioSyncV2Operation } from "./sanitario-v2.ts";

type Context = { farmId: string; clientId: string; clientTxId: string; actorUserId: string };
type Client = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{
  data: unknown; error: { code?: string } | null;
}> };

export async function executeAnimalDeath(
  client: Client,
  event: Operation,
  animal: Operation,
  agendas: ObitoAgendaOperation[],
  sanitary: SanitarioSyncV2Operation[],
  context: Context,
) {
  const ops = [event, animal, ...agendas, ...sanitary];
  const command = {
    fazenda_id: context.farmId,
    client_id: context.clientId,
    client_tx_id: context.clientTxId,
    client_op_id: event.client_op_id,
    state_op_id: animal.client_op_id,
    animal_id: animal.record.id,
    expected_revision: animal.expected_revision,
    data_saida: animal.record.data_saida,
    event: event.record,
    agendas: agendas.map((agenda) => ({ agenda_id: agenda.agenda_id, client_op_id: agenda.client_op_id })),
    sanitary,
  };
  try {
    const { data, error } = await client.rpc("internal_animal_death_v1", {
      actor_user_id: context.actorUserId,
      command,
    });
    if (error) {
      const status = error.code === "40001" || error.code === "23505" ? "CONFLICT"
        : error.code === "42501" || error.code?.startsWith("22") ? "REJECTED" : "RETRYABLE";
      return ops.map((op) => ({ op_id: op.client_op_id, status, reason_code: "DEATH_COMMAND_FAILED" }));
    }
    if (!data || typeof data !== "object" || Array.isArray(data) ||
        (data as Record<string, unknown>).animal_id !== animal.record.id ||
        (data as Record<string, unknown>).event_id !== event.record.id) {
      return ops.map((op) => ({ op_id: op.client_op_id, status: "RETRYABLE", reason_code: "DEATH_RESULT_INVALID" }));
    }
    const result = data as Record<string, unknown>;
    const ordinary = Array.isArray(result.agendas) ? result.agendas : [];
    const sanitaryResults = Array.isArray(result.sanitary) ? result.sanitary : [];
    return ops.map((op) => {
      const agendaIndex = agendas.findIndex((agenda) => agenda.client_op_id === op.client_op_id);
      const sanitaryIndex = sanitary.findIndex((item) => item.client_op_id === op.client_op_id);
      const canonical = agendaIndex >= 0 ? ordinary[agendaIndex] : sanitaryIndex >= 0 ? sanitaryResults[sanitaryIndex] : result;
      return { op_id: op.client_op_id, status: "APPLIED", canonical_result: canonical };
    });
  } catch {
    return ops.map((op) => ({ op_id: op.client_op_id, status: "RETRYABLE", reason_code: "DEATH_UNCONFIRMED" }));
  }
}
