import "fake-indexeddb/auto";
vi.mock("@/lib/supabase", () => ({ supabase: { auth: {
  getSession: async () => ({ data: { session: { user: { id: "test-owner" } } } }),
  onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
} } }));

import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/offline/db";
import { DEFAULT_FARM_LIFECYCLE_CONFIG } from "@/lib/farms/lifecycleConfig";
import { previewAnimalsImportV2, previewPastosImportV2 } from "../importV2";
import { persistImportV2Preview } from "../importV2Persistence";

function buildPreview() {
  return previewPastosImportV2({
    entity: "pastos",
    fazendaId: "farm-1",
    importId: "import-fixed",
    rawText: [
      "nome;area_ha",
      "Pasto 1;10",
      "Pasto 2;10",
    ].join("\n"),
    existing: { pastos: [] },
  });
}

describe("persistImportV2Preview", () => {
  beforeEach(async () => { await db.local_ownership.put({ key: "local-session", owner_user_id: "test-owner", updated_at: "now" }); });
  it("não enfileira descendente de chunk que falhou e preserva linha independente", async () => {
    const preview = previewAnimalsImportV2({ entity: "animais", fazendaId: "farm-1", importId: "import-fixo", rawText: "identificacao;sexo;pai\nPAI;M;\nFILHA;F;PAI\nOUTRO;F;", existing: { animais: [], lotes: [] }, lifecycleConfig: DEFAULT_FARM_LIFECYCLE_CONFIG });
    const parent = preview.operations.find((op) => op.record.identificacao === "PAI")!;
    const child = preview.operations.find((op) => op.record.identificacao === "FILHA")!;
    const independent = preview.operations.find((op) => op.record.identificacao === "OUTRO")!;
    preview.chunks = [
      { chunkId: "c1", index: 0, lineNumbers: [2], operations: [parent] },
      { chunkId: "c2", index: 1, lineNumbers: [3, 4], operations: [child, independent] },
    ];
    const createGestureFn = vi.fn().mockRejectedValueOnce(new Error("failed")).mockResolvedValue("ok");
    const result = await persistImportV2Preview(preview, { createGestureFn });
    expect(createGestureFn.mock.calls[1]?.[1].map((op) => op.record.identificacao)).toEqual(["OUTRO"]);
    expect(result.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineNumber: 3, status: "retryable" }),
      expect.objectContaining({ lineNumber: 4, status: "imported" }),
    ]));
  });

  it("mantém sucesso parcial explícito quando um chunk falha", async () => {
    const preview = buildPreview();
    const createGestureFn = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"));

    const result = await persistImportV2Preview(preview, { createGestureFn });

    expect(result.summary.retryable).toBe(2);
    expect(result.summary.imported).toBe(0);
    expect(result.chunks[0]).toMatchObject({ status: "retryable" });
    expect(result.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ lineNumber: 2, status: "retryable" }),
        expect.objectContaining({ lineNumber: 3, status: "retryable" }),
      ]),
    );
  });

  it("reutiliza client_tx_id e client_op_ids determinísticos em retry", async () => {
    const preview = buildPreview();
    const createGestureFn = vi.fn().mockResolvedValue("tx");

    await persistImportV2Preview(preview, { createGestureFn });
    await persistImportV2Preview(preview, { createGestureFn });

    expect(createGestureFn).toHaveBeenCalledTimes(2);
    expect(createGestureFn.mock.calls[0]?.[2]?.clientTxId).toEqual(createGestureFn.mock.calls[1]?.[2]?.clientTxId);
    expect(createGestureFn.mock.calls[0]?.[2]?.clientOpIds).toEqual(createGestureFn.mock.calls[1]?.[2]?.clientOpIds);
  });

  it("não chama o enqueue para erro estrutural determinístico", async () => {
    const preview = previewAnimalsImportV2({
      entity: "animais",
      fazendaId: "farm-1",
      rawText: "identificacao;sexo;**nome\nA-001;F;Estrela",
      existing: { animais: [], lotes: [] },
      lifecycleConfig: DEFAULT_FARM_LIFECYCLE_CONFIG,
    });
    const createGestureFn = vi.fn();

    const result = await persistImportV2Preview(preview, { createGestureFn });

    expect(createGestureFn).not.toHaveBeenCalled();
    expect(result.summary).toMatchObject({ imported: 0, retryable: 0 });
    expect(result.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ status: "rejected" })]),
    );
  });

  it("processa linha válida e mantém rejeição determinística separada de retry", async () => {
    const preview = previewAnimalsImportV2({
      entity: "animais",
      fazendaId: "farm-1",
      rawText: [
        "identificacao;sexo;nome",
        "A-001;F;Estrela",
        "A-002;F;**Valor corrompido",
      ].join("\n"),
      existing: { animais: [], lotes: [] },
      lifecycleConfig: DEFAULT_FARM_LIFECYCLE_CONFIG,
    });
    const createGestureFn = vi.fn().mockResolvedValue("tx");

    const result = await persistImportV2Preview(preview, { createGestureFn });

    expect(createGestureFn).toHaveBeenCalledTimes(1);
    expect(createGestureFn.mock.calls[0]?.[1]).toHaveLength(1);
    expect(result.summary).toMatchObject({
      imported: 1,
      rejected: 1,
      retryable: 0,
    });
    expect(result.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ lineNumber: 2, status: "imported" }),
        expect.objectContaining({ lineNumber: 3, status: "rejected" }),
      ]),
    );
  });
});
