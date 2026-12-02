/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
vi.mock("@/lib/supabase", () => ({ supabase: { auth: {
  getSession: async () => ({ data: { session: { user: { id: "test-owner" } } } }),
  onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
} } }));

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_FARM_LIFECYCLE_CONFIG } from "@/lib/farms/lifecycleConfig";
import { db } from "@/lib/offline/db";
import { createGesture, getCreateGestureDiagnostic } from "@/lib/offline/ops";
import { deterministicImportUuid, previewAnimalsImportV2 } from "../importV2";
import { persistImportV2Preview } from "../importV2Persistence";
import { loadImportHistory } from "../importTracking";

const HEADER =
  "identificacao;sexo;especie;lote;data_nascimento;data_entrada;origem;raca;nome;rfid;schema_version;template_version";

function validCsv(count: number) {
  return [
    HEADER,
    ...Array.from(
      { length: count },
      (_, index) =>
        `CG-${count}-${index + 1};F;bovino;;2024-01-10;;nascimento;nelore;Animal ${index + 1};;2;import-v2`,
    ),
  ].join("\n");
}

function preview(count: number) {
  return previewAnimalsImportV2({
    entity: "animais",
    fazendaId: "farm-create-gesture",
    importId: `import-create-gesture-${count}`,
    rawText: validCsv(count),
    existing: { animais: [], lotes: [] },
    lifecycleConfig: DEFAULT_FARM_LIFECYCLE_CONFIG,
  });
}

function previewForIdentity(
  identificacao: string,
  importId: string,
  fazendaId = "farm-create-gesture",
) {
  return previewAnimalsImportV2({
    entity: "animais",
    fazendaId,
    importId,
    rawText: ["identificacao;sexo;especie", `${identificacao};F;bovino`].join(
      "\n",
    ),
    existing: { animais: [], lotes: [] },
    lifecycleConfig: DEFAULT_FARM_LIFECYCLE_CONFIG,
  });
}

async function clearStores() {
  await Promise.all([
    db.state_animais.clear(),
    db.queue_gestures.clear(),
    db.queue_rejections.clear(),
    db.local_import_lines.clear(),
    db.queue_ops.clear(),
  ]);
}

describe("animal import createGesture regression", () => {
  beforeEach(async () => {
    vi.stubGlobal("localStorage", {
      getItem: () => "browser:test-create-gesture",
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    await clearStores();
    await db.local_ownership.put({ key: "local-session", owner_user_id: "test-owner", updated_at: "now" });
  });

  afterEach(async () => {
    await clearStores();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("mantém linha e confirmação individual após saída da fila e isola por fazenda", async () => {
    await persistImportV2Preview(preview(2));
    const gesture = (await db.queue_gestures.toArray())[0]!;
    const ops = await db.queue_ops.toArray();
    ops.sort((a, b) => a.record.payload.import_line - b.record.payload.import_line);
    await db.queue_gestures.update(gesture.client_tx_id, {
      status: "REJECTED", sync_result: "REJECTED",
      operation_results: [
        { op_id: ops[0]!.client_op_id, status: "APPLIED", matched: true, recorded_at: "2026-01-01" },
        { op_id: ops[1]!.client_op_id, status: "REJECTED", matched: true, recorded_at: "2026-01-01", reason_code: "INVALID", reason_message: "Dados inválidos" },
      ],
    });
    await db.queue_ops.delete(ops[0]!.client_op_id);
    expect(await loadImportHistory("outra-fazenda", "animais")).toEqual([]);
    expect(await loadImportHistory("farm-create-gesture", "animais")).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineNumber: 2, status: "applied" }),
      expect.objectContaining({ lineNumber: 3, status: "rejected", reason: "Dados inválidos" }),
    ]));
  });

  it("mostra retry pendente mesmo preservando rejeição histórica", async () => {
    await persistImportV2Preview(preview(1));
    const gesture = (await db.queue_gestures.toArray())[0]!;
    const op = (await db.queue_ops.toArray())[0]!;
    await db.queue_rejections.add({ fazenda_id: gesture.fazenda_id, client_tx_id: gesture.client_tx_id, client_op_id: op.client_op_id, table: op.table, action: op.action, reason_code: "FAIL", reason_message: "falhou", created_at: "2026-01-01" });
    await db.queue_ops.update(op.client_op_id, { sync_state: "PENDING" });
    await db.queue_gestures.update(gesture.client_tx_id, { status: "PENDING", operation_results: [{ op_id: op.client_op_id, status: "REJECTED", matched: true, recorded_at: "2026-01-01" }] });
    expect((await loadImportHistory(gesture.fazenda_id, "animais"))[0]?.status).toBe("pending");
    expect(await db.queue_rejections.count()).toBe(1);
  });

  it("não classifica progenitor remotamente rejeitado como importado no retry", async () => {
    const p = previewAnimalsImportV2({ entity: "animais", fazendaId: "farm-create-gesture", importId: "retry-parent", rawText: "identificacao;sexo;pai\nPAI;M;\nFILHA;F;PAI\nOUTRO;F;", existing: { animais: [], lotes: [] }, lifecycleConfig: DEFAULT_FARM_LIFECYCLE_CONFIG });
    const find = (name: string) => p.operations.find((op) => op.record.identificacao === name)!;
    p.chunks = [{ chunkId: "c1", index: 0, lineNumbers: [2], operations: [find("PAI")] }, { chunkId: "c2", index: 1, lineNumbers: [3,4], operations: [find("FILHA"), find("OUTRO")] }];
    const prefix = `${p.fazendaId}|${p.importId}|c1`;
    const opId = deterministicImportUuid(`${prefix}|line|2`);
    const txId = await createGesture(p.fazendaId, [find("PAI")], { clientTxId: deterministicImportUuid(`${prefix}|tx`), clientOpIds: [opId] });
    await db.queue_ops.update(opId, { sync_state: "REJECTED" });
    await db.queue_gestures.update(txId, { status: "REJECTED", sync_result: "REJECTED", operation_results: [{ op_id: opId, status: "REJECTED", matched: true, recorded_at: "2026-01-01" }] });
    const result = await persistImportV2Preview(p);
    expect(result.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineNumber: 2, status: "conflict" }),
      expect.objectContaining({ lineNumber: 3, status: "retryable" }),
      expect.objectContaining({ lineNumber: 4, status: "imported" }),
    ]));
    expect(await db.state_animais.get(String(find("FILHA").record.id))).toBeUndefined();
  });

  it("retoma falha parcial entre chunks sem duplicar linha independente", async () => {
    const p = previewAnimalsImportV2({ entity: "animais", fazendaId: "farm-create-gesture", importId: "retry-chunks", rawText: "identificacao;sexo;pai\nPAI;M;\nFILHA;F;PAI\nOUTRO;F;", existing: { animais: [], lotes: [] }, lifecycleConfig: DEFAULT_FARM_LIFECYCLE_CONFIG });
    const find = (name: string) => p.operations.find((op) => op.record.identificacao === name)!;
    p.chunks = [{ chunkId: "c1", index: 0, lineNumbers: [2], operations: [find("PAI")] }, { chunkId: "c2", index: 1, lineNumbers: [3,4], operations: [find("FILHA"), find("OUTRO")] }];
    let fail = true;
    const writer: typeof createGesture = async (...args) => {
      if (fail) { fail = false; throw new Error("falha local induzida"); }
      return createGesture(...args);
    };
    const first = await persistImportV2Preview(p, { createGestureFn: writer });
    expect(first.summary).toMatchObject({ imported: 1, retryable: 2 });
    const second = await persistImportV2Preview(p, { createGestureFn: writer });
    expect(second.summary).toMatchObject({ imported: 3, retryable: 0 });
    expect(await db.state_animais.count()).toBe(3);
    expect(await db.queue_ops.count()).toBe(3);
  });

  it("apresenta a identificação original sem confundi-la com a chave normalizada", async () => {
    await persistImportV2Preview(previewForIdentity("Á B", "apresentacao"));
    expect((await loadImportHistory("farm-create-gesture", "animais"))[0]?.identity).toBe("Á B");
  });

  it("preserva erros da prévia e falha local por linha após reabertura", async () => {
    const p = previewAnimalsImportV2({ entity: "animais", fazendaId: "farm-create-gesture", importId: "report-partial", rawText: "identificacao;sexo\nOK;F\nERRO;X", existing: { animais: [], lotes: [] }, lifecycleConfig: DEFAULT_FARM_LIFECYCLE_CONFIG });
    await persistImportV2Preview(p, { createGestureFn: async () => { throw new Error("falha local"); } });
    const reopened = await loadImportHistory(p.fazendaId, "animais");
    expect(reopened).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineNumber: 2, status: "retryable", reason: "falha local" }),
      expect.objectContaining({ lineNumber: 3, status: "preview_error" }),
    ]));
    expect(await loadImportHistory("outra-fazenda", "animais")).toEqual([]);
  });

  it("desfaz metadados locais se a fazenda muda durante a gravação do relatório", async () => {
    const p = preview(2);
    let checks = 0;
    await expect(persistImportV2Preview(p, { validateContext: () => { if (++checks === 4) throw new Error("IMPORT_FARM_CHANGED"); } })).rejects.toThrow("IMPORT_FARM_CHANGED");
    expect(await db.local_import_lines.count()).toBe(0);
    expect(await db.queue_ops.count()).toBe(0);
  });

  it("interrompe os próximos chunks após troca de fazenda e preserva o primeiro", async () => {
    const p = preview(2);
    p.chunks = p.operations.map((op, index) => ({ chunkId: `chunk-${index}`, index, lineNumbers: [index + 2], operations: [op] }));
    let currentFarm = p.fazendaId;
    const writer: typeof createGesture = async (...args) => {
      const result = await createGesture(...args);
      currentFarm = "other-farm";
      return result;
    };
    const result = await persistImportV2Preview(p, { createGestureFn: writer, validateContext: () => { if (currentFarm !== p.fazendaId) throw new Error("IMPORT_FARM_CHANGED"); } });
    expect(await db.queue_ops.count()).toBe(1);
    expect(await db.state_animais.count()).toBe(1);
    expect(result.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineNumber: 2, status: "imported" }),
      expect.objectContaining({ lineNumber: 3, status: "retryable" }),
    ]));
  });

  it("persiste atomicamente uma operação válida no createGesture isolado", async () => {
    const operation = preview(1).operations[0];
    expect(operation).toBeDefined();

    const txId = await createGesture("farm-create-gesture", [operation!]);

    await expect(db.queue_gestures.get(txId)).resolves.toMatchObject({
      client_tx_id: txId,
      status: "PENDING",
    });
    await expect(
      db.queue_ops.where("client_tx_id").equals(txId).count(),
    ).resolves.toBe(1);
    await expect(
      db.state_animais
        .where("fazenda_id")
        .equals("farm-create-gesture")
        .count(),
    ).resolves.toBe(1);
  });

  it.each([1, 2, 5, 10])(
    "faz enqueue real de %i animal(is) com um gesture e uma op por linha",
    async (count) => {
      const result = await persistImportV2Preview(preview(count));

      expect(result.summary).toMatchObject({ imported: count, retryable: 0 });
      expect(await db.queue_gestures.count()).toBe(1);
      expect(await db.queue_ops.count()).toBe(count);
      expect(await db.state_animais.count()).toBe(count);
    },
  );

  it("rejeita como conflito uma identidade normalizada cadastrada após a prévia", async () => {
    const stalePreview = previewForIdentity("BR001", "import-stale-preview");
    const [previewOperation] = stalePreview.operations;
    expect(previewOperation).toBeDefined();

    await createGesture(
      "farm-create-gesture",
      [
        {
          ...previewOperation!,
          record: {
            ...previewOperation!.record,
            id: "individual-animal",
            identificacao: "br 001",
          },
        },
      ],
      { enforceAnimalIdentificationUnique: true },
    );

    const result = await persistImportV2Preview(stalePreview);

    expect(result.summary).toMatchObject({
      imported: 0,
      retryable: 0,
      conflicts: 1,
    });
    expect(result.items).toEqual([
      expect.objectContaining({ lineNumber: 2, status: "conflict" }),
    ]);
    expect(await db.state_animais.count()).toBe(1);
    expect(await db.queue_ops.count()).toBe(1);
  });

  it("rejeita cadastro individual normalizado após a importação", async () => {
    const importedPreview = previewForIdentity(
      "BR001",
      "import-before-individual",
    );
    const [importedOperation] = importedPreview.operations;
    expect(importedOperation).toBeDefined();

    await persistImportV2Preview(importedPreview);

    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    await expect(
      createGesture(
        "farm-create-gesture",
        [
          {
            ...importedOperation!,
            record: {
              ...importedOperation!.record,
              id: "individual-animal",
              identificacao: "br 001",
            },
          },
        ],
        { enforceAnimalIdentificationUnique: true },
      ),
    ).rejects.toMatchObject({ code: "ANIMAL_IDENTIFICATION_DUPLICATE" });

    expect(await db.state_animais.count()).toBe(1);
    expect(await db.queue_ops.count()).toBe(1);
    consoleError.mockRestore();
  });

  it("mantém reimportação do mesmo preview idempotente", async () => {
    const samePreview = previewForIdentity("REIMPORT-001", "import-replay");

    await persistImportV2Preview(samePreview);
    const replay = await persistImportV2Preview(samePreview);

    expect(replay.summary).toMatchObject({ imported: 1, conflicts: 0 });
    expect(await db.state_animais.count()).toBe(1);
    expect(await db.queue_gestures.count()).toBe(1);
    expect(await db.queue_ops.count()).toBe(1);
  });

  it("serializa importações concorrentes da mesma identidade na fazenda", async () => {
    const results = await Promise.all([
      persistImportV2Preview(
        previewForIdentity("CONCURRENT-001", "import-concurrent-a"),
      ),
      persistImportV2Preview(
        previewForIdentity("CONCURRENT-001", "import-concurrent-b"),
      ),
    ]);

    expect(results.map((result) => result.summary.imported).sort()).toEqual([
      0, 1,
    ]);
    expect(results.map((result) => result.summary.conflicts).sort()).toEqual([
      0, 1,
    ]);
    expect(await db.state_animais.count()).toBe(1);
    expect(await db.queue_gestures.count()).toBe(1);
    expect(await db.queue_ops.count()).toBe(1);
  });

  it("permite a mesma identificação importada em fazendas diferentes", async () => {
    const results = await Promise.all([
      persistImportV2Preview(
        previewForIdentity("CROSS-FARM-001", "import-farm-a", "farm-a"),
      ),
      persistImportV2Preview(
        previewForIdentity("CROSS-FARM-001", "import-farm-b", "farm-b"),
      ),
    ]);

    expect(results.map((result) => result.summary.imported)).toEqual([1, 1]);
    expect(await db.state_animais.count()).toBe(2);
    expect(await db.queue_ops.count()).toBe(2);
  });

  it("preserva a exceção técnica e não deixa escrita parcial em falha real", async () => {
    const failedPreview = preview(2);
    const createGestureFn = async () =>
      createGesture("farm-create-gesture", failedPreview.operations, {
        clientTxId: "tx-duplicate-op-id",
        clientOpIds: ["duplicate-op-id", "duplicate-op-id"],
      });
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    const result = await persistImportV2Preview(failedPreview, {
      createGestureFn,
    });

    expect(result.summary).toMatchObject({ imported: 0, retryable: 2 });
    expect(result.chunks[0]?.technicalError).toMatchObject({
      code: "CREATE_GESTURE_FAILED",
      name: "BulkError",
      chunkId: "import-create-gesture-2:chunk:1",
      lineNumbers: [2, 3],
      createGesture: {
        stage: "write-operations",
        clientTxId: "tx-duplicate-op-id",
        operationCount: 2,
      },
    });
    expect(consoleError).toHaveBeenCalledWith(
      "[createGesture] failed",
      expect.objectContaining({ stage: "write-operations" }),
    );
    expect(await db.queue_gestures.count()).toBe(0);
    expect(await db.queue_ops.count()).toBe(0);
    expect(await db.state_animais.count()).toBe(0);
    consoleError.mockRestore();
  });

  it("mantém o objeto original da exceção disponível para diagnóstico", async () => {
    const operations = preview(2).operations;
    let caught: unknown;
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      await createGesture("farm-create-gesture", operations, {
        clientTxId: "tx-original-error",
        clientOpIds: ["duplicate-op-id", "duplicate-op-id"],
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toMatchObject({ name: "BulkError" });
    expect(getCreateGestureDiagnostic(caught)).toMatchObject({
      stage: "write-operations",
      clientTxId: "tx-original-error",
      operationCount: 2,
      error: { name: "BulkError" },
    });
  });
});
