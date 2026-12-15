import { describe, expect, it, vi } from "vitest";
import { executeCalfJourneyV1, isCalfJourneyV1 } from "./calf-journey-v1";
import { isLegacyOperation } from "./operation-routing";

const farm = "10000000-0000-4000-8000-000000000001";
const tx = "20000000-0000-4000-8000-000000000001";
const opId = "30000000-0000-4000-8000-000000000001";
const eventId = "40000000-0000-4000-8000-000000000001";
const animalId = "50000000-0000-4000-8000-000000000001";
const agendaId = "60000000-0000-4000-8000-000000000001";
const command = () => ({ domain: "calf_journey_v1", command: "apply_calf_journey", contract_version: 1,
  fazenda_id: farm, client_tx_id: tx, client_op_id: opId, agenda_id: agendaId,
  event: { id: eventId, animal_id: animalId, source_task_id: agendaId, occurred_at: "2026-05-08T15:00:00Z" },
  detail: { evento_id: eventId, peso_kg: 38 } });

describe("calf journey transport", () => {
  it("never routes an incomplete declaration through generic writes", () => {
    expect(isCalfJourneyV1({ command: "apply_calf_journey" })).toBe(true);
    expect(isCalfJourneyV1({ command: "apply_calf_initial_weight" })).toBe(true);
    expect(isLegacyOperation({ domain: "calf_journey_v1" } as never)).toBe(false);
  });
  it("rejects a different farm without invoking the database", async () => {
    const rpc = vi.fn();
    expect(await executeCalfJourneyV1({ rpc }, command(), { fazendaId: "other", clientTxId: tx })).toMatchObject({ status: "REJECTED" });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("keeps an unknown or mismatched receipt retryable without claiming success", async () => {
    for (const data of [null, { status: "APPLIED", event_id: "other" }]) {
      expect(await executeCalfJourneyV1({ rpc: async () => ({ data, error: null }) }, command(), { fazendaId: farm, clientTxId: tx }))
        .toMatchObject({ status: "RETRYABLE", commit_unknown: true });
    }
  });
  it("forwards the immutable command and validates the receipt", async () => {
    const rpc = vi.fn(async () => ({ data: { status: "APPLIED", fazenda_id: farm, event_id: eventId, client_op_id: opId, client_tx_id: tx }, error: null }));
    const input = command();
    expect(await executeCalfJourneyV1({ rpc }, input, { fazendaId: farm, clientTxId: tx })).toMatchObject({ status: "APPLIED", reconciliation_required: true });
    const { domain: _domain, command: _command, ...payload } = input;
    expect(rpc).toHaveBeenCalledWith("apply_calf_journey_command_v1", { p_command: payload });
  });
  it("sends a neonatal weight to the atomic initial-weight RPC without an agenda", async () => {
    const rpc = vi.fn(async () => ({ data: { status: "APPLIED", fazenda_id: farm, event_id: eventId, client_op_id: opId, client_tx_id: tx }, error: null }));
    const { agenda_id: _agenda, ...input } = command();
    const initial = { ...input, command: "apply_calf_initial_weight", event: { ...input.event, source_task_id: null, payload: { fase: "neonatal" } } };
    expect(await executeCalfJourneyV1({ rpc }, initial, { fazendaId: farm, clientTxId: tx })).toMatchObject({ status: "APPLIED" });
    expect(rpc.mock.calls[0][0]).toBe("apply_calf_initial_weight_v1");
  });
});
