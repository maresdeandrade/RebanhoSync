import { describe, expect, it, vi } from "vitest";
import { runRegistrarFinalizeGestureEffect } from "@/pages/Registrar/effects/finalizeGesture";
import { canEnqueueBirthSanitaryAgendaV2 } from "@/lib/sanitario/agenda/sanitaryPlanningSyncV2";
vi.mock("@/lib/sanitario/agenda/sanitaryPlanningSyncV2", () => ({ canEnqueueBirthSanitaryAgendaV2: vi.fn() }));

describe("finalizeGesture effect", () => {
  it("delegates createGesture with fazenda_id and ops", async () => {
    const createGestureFn = vi.fn(async () => "tx-999");
    const ops = [];
    const txId = await runRegistrarFinalizeGestureEffect({
      fazendaId: "farm-1",
      ops,
      createGestureFn,
    });

    expect(createGestureFn).toHaveBeenCalledTimes(1);
    expect(createGestureFn).toHaveBeenCalledWith("farm-1", ops);
    expect(txId).toBe("tx-999");
  });

  it("inclui as intenções neonatais na transação local", async () => {
    const createGestureFn = vi.fn(async () => "tx");
    const drafts = [{ animal_id: "calf" }] as never;
    await runRegistrarFinalizeGestureEffect({ fazendaId: "farm-1", ops: [], sanitarioAgendaV2: drafts, createGestureFn });
    expect(createGestureFn).toHaveBeenCalledWith("farm-1", [], expect.objectContaining({ sanitarioAgendaV2: drafts }));
  });

  it("enfileira as agendas quando o cutover sanitário local está habilitado", async () => {
    vi.mocked(canEnqueueBirthSanitaryAgendaV2).mockResolvedValue(true);
    const createGestureFn = vi.fn(async () => "tx");
    await runRegistrarFinalizeGestureEffect({ fazendaId: "farm-1", ops: [], sanitarioAgendaV2: [{ animal_id: "calf" }] as never, createGestureFn });
    expect(createGestureFn).toHaveBeenCalledWith("farm-1", [], expect.objectContaining({ enqueueSanitarioAgendaV2: true }));
  });
});
