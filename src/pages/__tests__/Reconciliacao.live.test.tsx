/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import "@testing-library/jest-dom";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { db } from "@/lib/offline/db";
import Reconciliacao from "@/pages/Reconciliacao";
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ activeFarmId: "farm-live" }) }));
vi.mock("@/utils/toast", () => ({ showError: vi.fn(), showSuccess: vi.fn() }));

describe("reconciliação reativa", () => {
  beforeEach(async () => {
    await db.queue_ops.clear(); await db.queue_gestures.clear(); await db.queue_rejections.clear(); await db.state_lotes.clear();
  });
  it("atualiza o estado após ACK sem mudar quantidade de rejeições", async () => {
    await db.queue_rejections.add({ client_tx_id: "tx", client_op_id: "op", fazenda_id: "farm-live", table: "animais", action: "INSERT", reason_code: "TEST", reason_message: "Conflito de teste", created_at: "2026-01-01T00:00:00.000Z" });
    await db.queue_gestures.add({ client_tx_id: "tx", fazenda_id: "farm-live", client_id: "client", status: "REJECTED", sync_result: "REJECTED", created_at: "2026-01-01T00:00:00.000Z" });
    await db.queue_ops.add({ client_tx_id: "tx", client_op_id: "op", table: "animais", action: "INSERT", record: {}, sync_state: "REJECTED", created_at: "2026-01-01T00:00:00.000Z" });
    render(<MemoryRouter><Reconciliacao /></MemoryRouter>);
    await screen.findByText("Pode reenfileirar");
    await db.transaction("rw", db.queue_ops, db.queue_gestures, async () => {
      await db.queue_ops.delete("op");
      await db.queue_gestures.update("tx", { status: "DONE", sync_result: "APPLIED", operation_results: [{ op_id: "op", status: "APPLIED", matched: true, recorded_at: "2026-01-02T00:00:00.000Z" }] });
    });
    await waitFor(() => expect(screen.getByText("Aplicada após reenvio")).toBeInTheDocument());
    expect(await db.queue_rejections.count()).toBe(1);
  });
});
