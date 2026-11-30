type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message?: string } | null }> };
type Command = Record<string, unknown> & { client_op_id: string; client_tx_id: string; fazenda_id: string; event_id: string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fields = ["contract_version", "fazenda_id", "client_tx_id", "client_op_id", "event_id", "lote_id", "from_pasto_id", "to_pasto_id", "expected_version", "occurred_at"];
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

export function isLotPastureV1Operation(value: unknown): value is Command {
  return record(value) && (value.domain === "movement_lot_pasture_v1" || value.command === "apply_lot_pasture");
}

export async function executeLotPastureV1(client: RpcClient, op: Command, context: { fazendaId: string; clientTxId: string }) {
  const identity = { fazenda_id: op.fazenda_id, event_id: op.event_id, client_op_id: op.client_op_id, client_tx_id: op.client_tx_id };
  const rejected = (reason_code: string) => ({ op_id: op.client_op_id, operation_identity: identity, status: "REJECTED", retryable: false, reconciliation_required: true, reason_code });
  const invalid = op.domain !== "movement_lot_pasture_v1" || op.command !== "apply_lot_pasture" || op.contract_version !== 1 ||
    Object.keys(op).some(key => !fields.includes(key) && key !== "domain" && key !== "command") ||
    ["fazenda_id", "client_tx_id", "client_op_id", "event_id", "lote_id"].some(key => typeof op[key] !== "string" || !uuid.test(op[key] as string)) ||
    ["from_pasto_id", "to_pasto_id"].some(key => !Object.hasOwn(op, key) || (op[key] !== null && (typeof op[key] !== "string" || !uuid.test(op[key] as string)))) ||
    typeof op.expected_version !== "string" || !/^(0|[1-9][0-9]*)$/.test(op.expected_version) ||
    typeof op.occurred_at !== "string" || Number.isNaN(Date.parse(op.occurred_at));
  if (invalid) return rejected("LOT_PASTURE_ENVELOPE_INVALID");
  if (op.fazenda_id !== context.fazendaId || op.client_tx_id !== context.clientTxId) return rejected("LOT_PASTURE_IDENTITY_MISMATCH");
  const unknown = () => ({ op_id: op.client_op_id, operation_identity: identity, status: "RETRYABLE", retryable: true, commit_unknown: true, reconciliation_required: true, reason_code: "LOT_PASTURE_RPC_UNCONFIRMED" });
  const input = Object.fromEntries(Object.entries(op).filter(([key]) => fields.includes(key)));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      Promise.resolve(client.rpc("apply_lot_pasture_movement_v1", { p_command: input })),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("RPC_TIMEOUT")), 12000); }),
    ]);
    if (response.error || !record(response.data) || !["STATE_APPLIED", "PROJECTION_CONFLICT", "REJECTED", "CONFLICT"].includes(String(response.data.status))) return unknown();
    const receipt = response.data;
    if (["STATE_APPLIED", "PROJECTION_CONFLICT"].includes(String(receipt.status)) &&
      ["fazenda_id", "event_id", "client_op_id", "client_tx_id"].some(key => receipt[key] !== op[key])) return unknown();
    const status = receipt.status === "STATE_APPLIED" ? "APPLIED" : receipt.status === "REJECTED" ? "REJECTED" : "CONFLICT";
    return { op_id: op.client_op_id, operation_identity: identity, status, retryable: false, reconciliation_required: true, reason_code: receipt.reason_code, canonical_result: receipt };
  } catch { return unknown(); }
  finally { if (timer !== undefined) clearTimeout(timer); }
}
