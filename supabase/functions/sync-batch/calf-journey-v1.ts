type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }> };
export type CalfJourneyV1 = Record<string, unknown> & { fazenda_id: string; client_op_id: string; client_tx_id: string; agenda_id?: string; event: Record<string, unknown>; detail: Record<string, unknown> };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const isUuid = (value: unknown): value is string => typeof value === "string" && uuid.test(value);

/** Recognize partial or future declarations before the generic operation path. */
export function isCalfJourneyV1(value: unknown): value is CalfJourneyV1 {
  return record(value) && ((typeof value.domain === "string" && value.domain.startsWith("calf_journey_")) || value.command === "apply_calf_journey" || value.command === "apply_calf_initial_weight");
}

export async function executeCalfJourneyV1(client: RpcClient, op: CalfJourneyV1, context: { fazendaId: string; clientTxId: string }) {
  const identity = { fazenda_id: op.fazenda_id, event_id: record(op.event) ? op.event.id : undefined, client_op_id: op.client_op_id, client_tx_id: op.client_tx_id };
  const rejected = (reason_code: string) => ({ op_id: op.client_op_id, operation_identity: identity, status: "REJECTED", retryable: false, reconciliation_required: true, reason_code });
  const allowed = ["domain", "command", "contract_version", "fazenda_id", "client_op_id", "client_tx_id", "agenda_id", "event", "detail", "movement"];
  const initial = op.command === "apply_calf_initial_weight";
  if (op.domain !== "calf_journey_v1" || (!initial && op.command !== "apply_calf_journey") || op.contract_version !== 1 ||
      Object.keys(op).some(key => !allowed.includes(key)) || ![op.fazenda_id, op.client_op_id, op.client_tx_id].every(isUuid) ||
      (initial ? op.agenda_id !== undefined || op.movement !== undefined : !isUuid(op.agenda_id)) ||
      !record(op.event) || !isUuid(op.event.id) || !isUuid(op.event.animal_id) || (initial ? op.event.source_task_id != null : op.event.source_task_id !== op.agenda_id) ||
      typeof op.event.occurred_at !== "string" || Number.isNaN(Date.parse(op.event.occurred_at)) ||
      !record(op.detail) || op.detail.evento_id !== op.event.id || (op.movement !== undefined && !record(op.movement)))
    return rejected("CALF_JOURNEY_ENVELOPE_INVALID");
  if (op.fazenda_id !== context.fazendaId || op.client_tx_id !== context.clientTxId) return rejected("CALF_JOURNEY_IDENTITY_MISMATCH");
  const unknown = () => ({ op_id: op.client_op_id, operation_identity: identity, status: "RETRYABLE", retryable: true, commit_unknown: true, reconciliation_required: true, reason_code: "CALF_JOURNEY_RPC_UNCONFIRMED" });
  const { domain: _domain, command: _command, ...input } = op;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      Promise.resolve(client.rpc(initial ? "apply_calf_initial_weight_v1" : "apply_calf_journey_command_v1", { p_command: input })),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("RPC_TIMEOUT")), 12000); }),
    ]);
    if (response.error && ["22P02", "22007", "22008"].includes(response.error.code ?? "")) return rejected("CALF_JOURNEY_INPUT_INVALID");
    if (response.error || !record(response.data) || !["APPLIED", "REJECTED", "CONFLICT"].includes(String(response.data.status))) return unknown();
    const receipt = response.data;
    if (receipt.status === "APPLIED" && Object.entries(identity).some(([key, value]) => receipt[key] !== value)) return unknown();
    return { op_id: op.client_op_id, operation_identity: identity, status: receipt.status, retryable: false, reconciliation_required: true, reason_code: receipt.reason_code, canonical_result: receipt };
  } catch { return unknown(); }
  finally { if (timer !== undefined) clearTimeout(timer); }
}
