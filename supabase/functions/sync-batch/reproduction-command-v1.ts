type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }> };
type Command = Record<string, unknown> & { fazenda_id: string; client_op_id: string; client_tx_id: string; event: Record<string, unknown>; detail: Record<string, unknown> };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const isUuid = (value: unknown): value is string => typeof value === "string" && uuid.test(value);

export function isReproductionCommandV1(value: unknown): value is Command {
  return record(value) && ((typeof value.domain === "string" && value.domain.startsWith("reproduction_")) || value.command === "apply_reproduction");
}

export async function executeReproductionCommandV1(client: RpcClient, op: Command, context: { fazendaId: string; clientTxId: string }) {
  const identity = { fazenda_id: op.fazenda_id, event_id: record(op.event) ? op.event.id : undefined, client_op_id: op.client_op_id, client_tx_id: op.client_tx_id };
  const rejected = (reason_code: string) => ({ op_id: op.client_op_id, operation_identity: identity, status: "REJECTED", retryable: false, reconciliation_required: true, reason_code });
  const allowed = ["domain", "command", "contract_version", "fazenda_id", "client_op_id", "client_tx_id", "event", "detail", "calves"];
  if (op.domain !== "reproduction_v1" || op.command !== "apply_reproduction" || op.contract_version !== 1 ||
      Object.keys(op).some(key => !allowed.includes(key)) || !isUuid(op.fazenda_id) || !isUuid(op.client_op_id) || !isUuid(op.client_tx_id) ||
      !record(op.event) || !isUuid(op.event.id) || !isUuid(op.event.animal_id) || typeof op.event.occurred_at !== "string" || Number.isNaN(Date.parse(op.event.occurred_at)) ||
      !record(op.detail) || typeof op.detail.tipo !== "string") return rejected("REPRODUCTION_ENVELOPE_INVALID");
  if (op.fazenda_id !== context.fazendaId || op.client_tx_id !== context.clientTxId) return rejected("REPRODUCTION_IDENTITY_MISMATCH");
  const unknown = () => ({ op_id: op.client_op_id, operation_identity: identity, status: "RETRYABLE", retryable: true, commit_unknown: true, reconciliation_required: true, reason_code: "REPRODUCTION_RPC_UNCONFIRMED" });
  const { domain: _domain, command: _command, ...input } = op;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      Promise.resolve(client.rpc("apply_reproduction_command_v1", { p_command: input })),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("RPC_TIMEOUT")), 12000); }),
    ]);
    if (response.error && ["22P02", "22007", "22008"].includes(response.error.code ?? "")) return rejected("REPRODUCTION_INPUT_INVALID");
    if (response.error || !record(response.data) || !["APPLIED", "REJECTED", "CONFLICT"].includes(String(response.data.status))) return unknown();
    const receipt = response.data;
    if (receipt.status === "APPLIED" && Object.entries(identity).some(([key, value]) => receipt[key] !== value)) return unknown();
    return { op_id: op.client_op_id, operation_identity: identity, status: receipt.status, retryable: false, reconciliation_required: true, reason_code: receipt.reason_code, canonical_result: receipt };
  } catch { return unknown(); }
  finally { if (timer !== undefined) clearTimeout(timer); }
}
