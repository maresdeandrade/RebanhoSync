import { describe, expect, it } from "vitest";
import { buildReproductionCommandOperation, selectReproductionReadyOps, hasPendingBirthForOperations } from "../reproductionCommand";
import type { Operation } from "../types";

const event = { client_op_id: "event-op", client_tx_id: "tx", table: "eventos", action: "INSERT", created_at: "2026-01-01", record: { id: "event", fazenda_id: "farm", dominio: "reproducao", animal_id: "cow", occurred_at: "2026-01-01T12:00:00Z", client_op_id: "event-op", client_tx_id: "tx", payload: {} } } as Operation;
const detail = { client_op_id: "detail-op", client_tx_id: "tx", table: "eventos_reproducao", action: "INSERT", created_at: "2026-01-01", record: { evento_id: "event", fazenda_id: "farm", tipo: "IA", macho_id: "bull", client_op_id: "detail-op", client_tx_id: "tx", payload: { schema_version: 1 } } } as Operation;

describe("reproduction command preparation", () => {
  it("retém fatos posteriores da cria até o parto deixar a fila", () => {
    const birth = { ...event, table: "reproduction_v1", record: { fazenda_id: "farm", calves: [{ id: "calf" }] } } as Operation;
    const update = { ...event, client_tx_id: "later", table: "animais", action: "UPDATE", record: { id: "calf", fazenda_id: "farm" } } as Operation;
    expect(hasPendingBirthForOperations([update], [birth], "farm")).toBe(true);
    expect(hasPendingBirthForOperations([update], [{ ...birth, sync_state: "REJECTED" }], "farm")).toBe(true);
    expect(hasPendingBirthForOperations([update], [], "farm")).toBe(false);
    expect(hasPendingBirthForOperations([update], [birth], "other-farm")).toBe(false);
    const sanitary = { ...update, table: "sanitario_v2", record: { fazenda_id: "farm", domain: "sanitario_v2", command: "apply_factual_core", payload: { event: { animal_id: "calf" } } } } as Operation;
    expect(hasPendingBirthForOperations([sanitary], [birth], "farm")).toBe(true);
    sanitary.record.payload = { event_animals: [{ animal_id: "calf" }] };
    expect(hasPendingBirthForOperations([sanitary], [birth], "farm")).toBe(true);
    const laterReproduction = { ...update, table: "reproduction_v1", record: { fazenda_id: "farm", event: { animal_id: "calf" } } } as Operation;
    expect(hasPendingBirthForOperations([laterReproduction], [birth], "farm")).toBe(true);
    const movement = { ...update, table: "movement_v1", record: { fazenda_id: "farm", subject_type: "animal", subject_id: "calf" } } as Operation;
    expect(hasPendingBirthForOperations([movement], [birth], "farm")).toBe(true);
  });
  it("combines the two factual operations without losing identity or metadata", () => {
    const op = buildReproductionCommandOperation([event, detail], "farm");
    expect(op).toMatchObject({ client_op_id: "event-op", client_tx_id: "tx", table: "reproduction_v1", action: "INSERT", sync_state: "PENDING", record: { domain: "reproduction_v1", command: "apply_reproduction", contract_version: 1, fazenda_id: "farm", client_op_id: "event-op", client_tx_id: "tx", event: event.record, detail: detail.record } });
  });
  it("rejects incomplete, cross-farm, or mismatched factual pairs", () => {
    expect(() => buildReproductionCommandOperation([event], "farm")).toThrow("REPRODUCTION_PAIR_INVALID");
    expect(() => buildReproductionCommandOperation([event, { ...detail, record: { ...detail.record, fazenda_id: "other" } }], "farm")).toThrow("REPRODUCTION_PAIR_INVALID");
    expect(() => buildReproductionCommandOperation([event, { ...detail, record: { ...detail.record, evento_id: "other" } }], "farm")).toThrow("REPRODUCTION_PAIR_INVALID");
  });
  it("holds companion effects until the command is reconciled", () => {
    const command = buildReproductionCommandOperation([event, detail], "farm");
    const companion = { ...event, client_op_id: "animal-op", table: "animais", action: "UPDATE" } as Operation;
    expect(selectReproductionReadyOps([command, companion], [command, companion])).toEqual([command]);
    expect(selectReproductionReadyOps([{ ...command, sync_state: "RECONCILE" }, companion], [companion])).toEqual([]);
    expect(selectReproductionReadyOps([companion], [companion])).toEqual([companion]);
  });
});
