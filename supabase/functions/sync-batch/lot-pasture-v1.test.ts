import { describe, expect, it, vi } from "vitest";
import { executeLotPastureV1, isLotPastureV1Operation } from "./lot-pasture-v1";

const farm = "10000000-0000-4000-8000-000000000001";
const tx = "20000000-0000-4000-8000-000000000001";
const command = () => ({ domain: "movement_lot_pasture_v1", command: "apply_lot_pasture", contract_version: 1, fazenda_id: farm, client_tx_id: tx, client_op_id: "30000000-0000-4000-8000-000000000001", event_id: "40000000-0000-4000-8000-000000000001", lote_id: "50000000-0000-4000-8000-000000000001", from_pasto_id: null, to_pasto_id: "60000000-0000-4000-8000-000000000001", expected_version: "0", occurred_at: "2026-10-01T12:00:00Z" });

describe("transporte de lote para pasto", () => {
  it("identifica declaração parcial sem enviá-la ao writer genérico", () => {
    expect(isLotPastureV1Operation({ command: "apply_lot_pasture" })).toBe(true);
  });
  it("preserva identidade e rejeita farm diferente antes da RPC", async () => {
    const rpc = vi.fn();
    const result = await executeLotPastureV1({ rpc }, command(), { fazendaId: "other", clientTxId: tx });
    expect(result.status).toBe("REJECTED");
    expect(rpc).not.toHaveBeenCalled();
  });
  it("mapeia conflito de projeção sem tratar como sucesso", async () => {
    const rpc = vi.fn(async () => ({ data: { ...command(), status: "PROJECTION_CONFLICT", reason_code: "LOT_PASTURE_SNAPSHOT_CHANGED" }, error: null }));
    const result = await executeLotPastureV1({ rpc }, command(), { fazendaId: farm, clientTxId: tx });
    expect(result).toMatchObject({ status: "CONFLICT", reason_code: "LOT_PASTURE_SNAPSHOT_CHANGED", reconciliation_required: true });
  });
  it("retém resultado desconhecido para retry quando a RPC falha", async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { message: "network" } }));
    const result = await executeLotPastureV1({ rpc }, command(), { fazendaId: farm, clientTxId: tx });
    expect(result).toMatchObject({ status: "RETRYABLE", commit_unknown: true });
  });
  it("não aceita recibo de operação diferente", async () => {
    const rpc = vi.fn(async () => ({ data: { status: "STATE_APPLIED", event_id: "other" }, error: null }));
    expect((await executeLotPastureV1({ rpc }, command(), { fazendaId: farm, clientTxId: tx })).status).toBe("RETRYABLE");
  });
});
