import type { Operation } from "./rules.ts";

type WithdrawalContext = {
  farmId: string;
  clientId: string;
  clientTxId: string;
  actorUserId: string;
};

type WithdrawalClient = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{
    data: unknown;
    error: { code?: string; message?: string } | null;
  }>;
};

export async function executeAnimalWithdrawal(
  client: WithdrawalClient,
  pairs: Array<{ animal: Operation; link: Operation }>,
  context: WithdrawalContext,
  society?: Operation,
  additionalLinks: Operation[] = [],
) {
  const commands = pairs.map(({ animal, link }) => ({
    fazenda_id: context.farmId,
    client_id: context.clientId,
    client_tx_id: context.clientTxId,
    client_op_id: animal.client_op_id,
    link_op_id: link.client_op_id,
    animal_id: animal.record.id,
    link_id: link.record.id,
    expected_revision: animal.expected_revision,
    data_saida: animal.record.data_saida,
    motivo_saida: link.record.motivo_saida,
    ...(society ? { society_close: { id: society.record.id, data_fim: society.record.data_fim, client_op_id: society.client_op_id } } : {}),
    ...(society ? { additional_links: additionalLinks.map((item) => ({ id: item.record.id, client_op_id: item.client_op_id,
      data_saida: item.record.data_saida, motivo_saida: item.record.motivo_saida,
      ...(item.record.payload === undefined ? {} : { payload: item.record.payload }) })) } : {}),
    ...(animal.record.payload === undefined ? {} : { animal_payload: animal.record.payload }),
    ...(link.record.payload === undefined ? {} : { link_payload: link.record.payload }),
  }));
  const ids = [...pairs.flatMap(({ animal, link }) => [animal.client_op_id, link.client_op_id]), ...additionalLinks.map((item) => item.client_op_id), ...(society ? [society.client_op_id] : [])];
  try {
    const { data, error } = await client.rpc("internal_animal_withdrawal_batch_v1", {
      actor_user_id: context.actorUserId,
      commands,
    });
    if (error) {
      const legacyRecovery = pairs.some(({ link }) => !!link.record.payload && typeof link.record.payload === "object" &&
        !Array.isArray(link.record.payload) && "legacyExpectedBefore" in link.record.payload);
      if (error.message?.includes("WITHDRAWAL_LEGACY_STALE")) {
        return ids.map((op_id) => ({ op_id, status: "RETRYABLE", reason_code: "WITHDRAWAL_LEGACY_REVIEW_REQUIRED" }));
      }
      if (legacyRecovery && error.code === "42501")
        return ids.map((op_id) => ({ op_id, status: "RETRYABLE", reason_code: "WITHDRAWAL_PERMISSION_RETRY" }));
      const conflict = error.code === "40001" || error.code === "23505";
      const rejected = error.code === "42501" || error.code?.startsWith("22");
      const status = conflict ? "CONFLICT" : rejected ? "REJECTED" : "RETRYABLE";
      return ids.map((op_id) => ({ op_id, status, reason_code: "WITHDRAWAL_COMMAND_FAILED" }));
    }
    if (!Array.isArray(data) || data.length !== pairs.length ||
        pairs.some(({ animal, link }) => !data.some((item) =>
          item && typeof item === "object" && item.animal_id === animal.record.id && item.link_id === link.record.id))) {
      return ids.map((op_id) => ({ op_id, status: "RETRYABLE", reason_code: "WITHDRAWAL_RESULT_INVALID" }));
    }
    const results = pairs.flatMap(({ animal, link }) => {
      const canonical = data.find((item) => item.animal_id === animal.record.id);
      return [animal.client_op_id, link.client_op_id].map((op_id) => ({ op_id, status: "APPLIED", canonical_result: canonical }));
    });
    if (society) results.push({ op_id: society.client_op_id, status: "APPLIED", canonical_result: data[0] });
    for (const link of additionalLinks) results.push({ op_id: link.client_op_id, status: "APPLIED", canonical_result: data[0] });
    return results;
  } catch {
    return ids.map((op_id) => ({ op_id, status: "RETRYABLE", reason_code: "WITHDRAWAL_UNCONFIRMED" }));
  }
}

export async function executeSocietyClosure(client: WithdrawalClient, society: Operation, links: Operation[], context: WithdrawalContext) {
  const ids = [society.client_op_id, ...links.map(link => link.client_op_id)];
  const command = { fazenda_id: context.farmId, client_id: context.clientId, client_tx_id: context.clientTxId,
    society_id: society.record.id, society_op_id: society.client_op_id, data_fim: society.record.data_fim,
    links: links.map(link => ({ id: link.record.id, client_op_id: link.client_op_id, data_saida: link.record.data_saida,
      motivo_saida: link.record.motivo_saida, payload: link.record.payload })) };
  try {
    const { data, error } = await client.rpc("internal_society_closure_v1", { actor_user_id: context.actorUserId, command });
    if (error) {
      const review = error.message?.includes("SOCIETY_INCOMPLETE") === true;
      const status = review ? "RETRYABLE" : error.code === "40001" || error.code === "23505" ? "CONFLICT"
        : error.code === "42501" || error.code?.startsWith("22") ? "REJECTED" : "RETRYABLE";
      return ids.map(op_id => ({ op_id, status, reason_code: review ? "WITHDRAWAL_LEGACY_REVIEW_REQUIRED" : "SOCIETY_COMMAND_FAILED" }));
    }
    if (!data || typeof data !== "object" || Array.isArray(data) || (data as Record<string, unknown>).society_id !== society.record.id)
      return ids.map(op_id => ({ op_id, status: "RETRYABLE", reason_code: "SOCIETY_RESULT_INVALID" }));
    return ids.map(op_id => ({ op_id, status: "APPLIED", canonical_result: data }));
  } catch {
    return ids.map(op_id => ({ op_id, status: "RETRYABLE", reason_code: "SOCIETY_UNCONFIRMED" }));
  }
}
