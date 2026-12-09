import { describe, expect, it, vi } from "vitest";
import { executeReproductionCommandV1, isReproductionCommandV1 } from "./reproduction-command-v1";
import { isLegacyOperation } from "./operation-routing";

const farm = "10000000-0000-4000-8000-000000000001";
const tx = "20000000-0000-4000-8000-000000000001";
const opId = "30000000-0000-4000-8000-000000000001";
const eventId = "40000000-0000-4000-8000-000000000001";
const animalId = "50000000-0000-4000-8000-000000000001";
const command = () => ({ domain: "reproduction_v1", command: "apply_reproduction", contract_version: 1, fazenda_id: farm, client_tx_id: tx, client_op_id: opId, event: { id: eventId, animal_id: animalId, occurred_at: "2026-02-01T12:00:00Z", payload: {} }, detail: { tipo: "diagnostico", payload: { resultado: "positivo", episode_evento_id: eventId } } });

describe("reproductive command transport", () => {
  it("routes partial declarations away from generic writers", () => {
    expect(isReproductionCommandV1({ command: "apply_reproduction" })).toBe(true);
    expect(isLegacyOperation({ domain: "reproduction_v1" } as never)).toBe(false);
  });
  it("rejects a mismatched farm without making an RPC", async () => {
    const rpc = vi.fn();
    const result = await executeReproductionCommandV1({ rpc }, command(), { fazendaId: "other", clientTxId: tx });
    expect(result).toMatchObject({ status: "REJECTED", reason_code: "REPRODUCTION_IDENTITY_MISMATCH" });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("preserves the original command and validates the returned identity", async () => {
    const rpc = vi.fn(async () => ({ data: { status: "APPLIED", fazenda_id: farm, event_id: eventId, client_op_id: opId, client_tx_id: tx, replayed: true }, error: null }));
    const input = command();
    const result = await executeReproductionCommandV1({ rpc }, input, { fazendaId: farm, clientTxId: tx });
    expect(result).toMatchObject({ status: "APPLIED", reconciliation_required: true, canonical_result: { replayed: true } });
    const { domain: _domain, command: _command, ...payload } = input;
    expect(rpc).toHaveBeenCalledWith("apply_reproduction_command_v1", { p_command: payload });
  });
  it("retains an unknown commit outcome for retry on network failure or wrong receipt", async () => {
    for (const response of [{ data: null, error: { message: "network" } }, { data: { status: "APPLIED", event_id: "other" }, error: null }]) {
      const result = await executeReproductionCommandV1({ rpc: async () => response }, command(), { fazendaId: farm, clientTxId: tx });
      expect(result).toMatchObject({ status: "RETRYABLE", commit_unknown: true, reconciliation_required: true });
    }
  });
  it("rejects a malformed SQL value whose transaction was definitely aborted", async () => {
    const result = await executeReproductionCommandV1({ rpc: async () => ({ data:null, error:{ code:"22P02", message:"invalid uuid" } }) }, command(), { fazendaId:farm, clientTxId:tx });
    expect(result).toMatchObject({status:"REJECTED",retryable:false,reason_code:"REPRODUCTION_INPUT_INVALID"});
  });
});
