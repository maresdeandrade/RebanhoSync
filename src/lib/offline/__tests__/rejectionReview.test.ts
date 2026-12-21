/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../localReadBoundary", () => ({ requireTenantSensitiveAccess: vi.fn(async () => undefined), getCurrentLocalReadOwnership: vi.fn(async () => ({ status: "OWNED", currentUserId: "user-1" })) }));
import { db } from "../db";
import { appendRejectionReview, removeRejection, purgeRejections } from "../rejections";

describe("revisão explícita de rejeição", () => {
  beforeEach(async () => { await db.queue_rejections.clear(); });
  it("preserva rejeição e registra reconhecimento e reabertura sucessivos", async () => {
    const original = { client_tx_id: "old", client_op_id: "old-op", fazenda_id: "farm-a", table: "movement_v1", action: "INSERT", reason_code: "CONFLICT", reason_message: "Conflito", created_at: "2026-01-01T00:00:00.000Z" };
    const id = await db.queue_rejections.add(original);
    await appendRejectionReview("farm-a", id, "reviewed", "Conflito examinado", true);
    await appendRejectionReview("farm-a", id, "reopened", "Nova evidência");
    const stored = await db.queue_rejections.get(id);
    expect(stored).toMatchObject(original);
    expect(stored?.review_history).toEqual([expect.objectContaining({ action: "reviewed", actor_id: "user-1", reason: "Conflito examinado" }), expect.objectContaining({ action: "reopened", actor_id: "user-1", reason: "Nova evidência" })]);
  });
  it("exige confirmação explícita de ausência de ação operacional pendente", async () => {
    const id = await db.queue_rejections.add({ client_tx_id: "tx", client_op_id: "op", fazenda_id: "farm-a", table: "animais", action: "INSERT", reason_code: "X", reason_message: "X", created_at: "2026-01-01T00:00:00.000Z" });
    await expect(appendRejectionReview("farm-a", id, "reviewed", "ciência", false)).rejects.toThrow();
    expect((await db.queue_rejections.get(id))?.review_history).toBeUndefined();
  });
  it("não aceita revisão sem justificativa nem outra fazenda", async () => {
    const id = await db.queue_rejections.add({ client_tx_id: "old", client_op_id: "old-op", fazenda_id: "farm-a", table: "animais", action: "INSERT", reason_code: "X", reason_message: "X", created_at: "2026-01-01T00:00:00.000Z" });
    await expect(appendRejectionReview("farm-a", id, "reviewed", " ", true)).rejects.toThrow();
    await expect(appendRejectionReview("farm-b", id, "reviewed", "examinado", true)).rejects.toThrow();
    expect((await db.queue_rejections.get(id))?.review_history).toBeUndefined();
  });

  it("mantém a revisão do fato tardio enquanto a operação está retida", async () => {
    const original = { client_tx_id: "late", client_op_id: "fact", fazenda_id: "farm-a", table: "eventos", action: "INSERT", reason_code: "CONFLICT", reason_message: "Agenda cancelada", created_at: "2020-01-01T00:00:00.000Z" };
    const id = await db.queue_rejections.add(original);
    await db.queue_ops.add({ client_tx_id: "late", client_op_id: "fact", table: "eventos", action: "INSERT", record: { source_task_id: "cancelled" }, sync_state: "REJECTED", created_at: original.created_at });
    await appendRejectionReview("farm-a", id, "reviewed", "Conferido", true);
    expect((await purgeRejections({ olderThanDays: 7, dryRun: true })).deletedCount).toBe(0);
    expect((await purgeRejections({ olderThanDays: 7, fazendaId: "farm-a" })).deletedCount).toBe(0);
    expect(await removeRejection("farm-a", id)).toBe(false);
    await appendRejectionReview("farm-a", id, "reopened", "Nova evidência");
    expect((await db.queue_rejections.get(id))?.review_history).toHaveLength(2);
    expect((await db.queue_ops.get("fact"))?.sync_state).toBe("REJECTED");
    await db.queue_ops.delete("fact");
    expect(await removeRejection("farm-b", id)).toBe(false);
    expect(await removeRejection("farm-a", id)).toBe(true);
  });
});
