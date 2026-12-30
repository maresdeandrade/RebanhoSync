/**
 * @vitest-environment jsdom
 *
 * F24.2C3B — durable reconciliation obligations.
 * Uses fake-indexeddb for real Dexie operations (no fragile mocks).
 */
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  activeFarmId: "farm-c3b-active",
  pullDataForFarm: vi.fn<typeof import("../pull").pullDataForFarm>(async () => undefined),
  pullInitialData: vi.fn(async () => undefined),
  pullSanitarioAgendaV2: vi.fn(async () => undefined),
  pullSanitarioV2CutoverState: vi.fn(async () => undefined),
  pullReproductionDiagnosisState: vi.fn(async () => undefined),
  from: vi.fn(),
}));

vi.mock("@/lib/storage", () => ({
  getActiveFarmId: vi.fn(() => mocks.activeFarmId),
}));

vi.mock("../pull", () => ({
  pullDataForFarm: mocks.pullDataForFarm,
  pullInitialData: mocks.pullInitialData,
  pullSanitarioAgendaV2: mocks.pullSanitarioAgendaV2,
  pullSanitarioV2CutoverState: mocks.pullSanitarioV2CutoverState,
  DEFAULT_REMOTE_TABLES: ["eventos", "agenda_itens"],
}));

vi.mock("@/lib/reproduction/remoteSync", () => ({
  pullReproductionDiagnosisState: mocks.pullReproductionDiagnosisState,
}));

vi.mock("@/lib/supabase", () => ({
  supabase: {
    from: mocks.from,
    auth: {
      getSession: vi.fn(async () => ({
        data: {
          session: {
            user: { id: "user-c3b" },
            access_token: "token-c3b",
            expires_at: Math.floor(Date.now() / 1000) + 3600,
          },
        },
        error: null,
      })),
      refreshSession: vi.fn(),
    },
  },
}));

vi.mock("@/lib/telemetry/pilotMetrics", () => ({
  trackPilotMetric: vi.fn(async () => undefined),
  flushPilotMetrics: vi.fn(async () => undefined),
}));

import { buildEventGesture } from "@/lib/events/buildEventGesture";
import { supabase } from "@/lib/supabase";
import { db } from "../db";
import { createGesture } from "../ops";
import { establishLocalOwnership } from "../ownership";
import {
  deleteReconciliationObligationIfGenerationMatches,
  listReconciliationObligations,
  reconciliationObligationKey,
  upsertReconciliationObligations,
} from "../reconciliationObligations";
import {
  drainReconciliationObligations,
  processGesture,
  recoverErroredGesturesOnce,
  startSyncWorker,
  stopSyncWorker,
} from "../syncWorker";
import type { ReconciliationObligation } from "../reconciliationTypes";
import { exportSyncDiagnostics } from "../rejections";

const ownershipSession = (userId: string) =>
  ({ user: { id: userId } }) as Parameters<
    typeof establishLocalOwnership
  >[0];

const farmId = "10000000-0000-4000-8000-000000000001";
const otherFarmId = "10000000-0000-4000-8000-000000000002";
const eventId = "40000000-0000-4000-8000-000000000001";
const txId = "50000000-0000-4000-8000-000000000001";
const opIds = [
  "60000000-0000-4000-8000-000000000001",
  "60000000-0000-4000-8000-000000000002",
];

async function clearStores() {
  await db.transaction(
    "rw",
    [
      db.event_eventos,
      db.event_eventos_pesagem,
      db.state_animais,
      db.queue_gestures,
      db.queue_ops,
      db.sync_reconcile_obligations,
      db.local_ownership,
      db.local_animal_edit_drafts_v2,
    ],
    async () => {
      await db.event_eventos.clear();
      await db.event_eventos_pesagem.clear();
      await db.state_animais.clear();
      await db.queue_gestures.clear();
      await db.queue_ops.clear();
      await db.sync_reconcile_obligations.clear();
      await db.local_ownership.clear();
      await db.local_animal_edit_drafts_v2.clear();
    },
  );
}

async function seedWeightGesture() {
  const built = buildEventGesture({
    dominio: "pesagem",
    fazendaId: farmId,
    eventId,
    animalId: "20000000-0000-4000-8000-000000000001",
    occurredAt: "2026-09-18T12:00:00.000Z",
    sourceTaskId: null,
    pesoKg: 250.5,
    observacoes: "F24.2C3B reconciliation obligation",
    payload: { source: "f24_2c3b" },
  });
  await createGesture(farmId, built.ops, {
    clientTxId: txId,
    clientOpIds: opIds,
  });
}

function appliedResponse() {
  return new Response(
    JSON.stringify({
      results: opIds.map((opId) => ({ op_id: opId, status: "APPLIED" })),
    }),
    { status: 200 },
  );
}

async function loadGesture() {
  const gesture = await db.queue_gestures.get(txId);
  if (!gesture) throw new Error("gesture not found");
  return gesture;
}

async function loadFirstReconciliationLink(tx: string) {
  return (await db.queue_gestures.get(tx))?.diagnostics?.reconciliation?.[0];
}

function expectPendingRaceObligation(pending: ReconciliationObligation | undefined, generation: string | undefined) {
  expect(pending?.generation_id).toBe(generation);
  expect(pending?.tables).toEqual(expect.arrayContaining(["animais", "eventos_pesagem"]));
  expect(pending?.diagnostics?.origins).toHaveLength(2);
}

async function getObligation(
  farm: string,
  scope: "factual" | "sanitario-v2" | "agenda-v2" | "reproduction",
): Promise<ReconciliationObligation | undefined> {
  return db.sync_reconcile_obligations.get(
    reconciliationObligationKey(farm, scope),
  );
}

async function flushMicrotasks() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("reconciliation obligations store", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    mocks.activeFarmId = "farm-c3b-active";
    await clearStores();
  });

  afterEach(async () => {
    await clearStores();
  });

  it("upsert deduplica por fazenda+scope e faz merge das tabelas (T9)", async () => {
    await upsertReconciliationObligations([
      { fazendaId: farmId, scope: "factual", tables: ["eventos"] },
    ]);
    await upsertReconciliationObligations([
      {
        fazendaId: farmId,
        scope: "factual",
        tables: ["eventos", "agenda_itens"],
      },
    ]);

    const all = await listReconciliationObligations(farmId);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      fazenda_id: farmId,
      scope: "factual",
      tables: ["agenda_itens", "eventos"],
    });
  });

  it("cada upsert gera um novo generation_id (T13)", async () => {
    await upsertReconciliationObligations([
      { fazendaId: farmId, scope: "factual", tables: ["eventos"] },
    ]);
    const first = await getObligation(farmId, "factual");
    await upsertReconciliationObligations([
      { fazendaId: farmId, scope: "factual", tables: ["agenda_itens"] },
    ]);
    const second = await getObligation(farmId, "factual");

    expect(first?.generation_id).toBeTruthy();
    expect(second?.generation_id).toBeTruthy();
    expect(second?.generation_id).not.toBe(first?.generation_id);
    expect(second?.created_at).toBe(first?.created_at);
  });

  it("conditional delete remove somente o generation observado", async () => {
    await upsertReconciliationObligations([
      { fazendaId: farmId, scope: "agenda-v2" },
    ]);
    const loaded = await getObligation(farmId, "agenda-v2");
    expect(loaded).toBeDefined();

    const deleted = await deleteReconciliationObligationIfGenerationMatches(
      loaded!.key,
      loaded!.generation_id,
    );
    expect(deleted).toBe(true);
    expect(await getObligation(farmId, "agenda-v2")).toBeUndefined();
  });

  it("conditional delete com generation antigo preserva a obrigacao nova (T13)", async () => {
    await upsertReconciliationObligations([
      { fazendaId: farmId, scope: "agenda-v2" },
    ]);
    const stale = await getObligation(farmId, "agenda-v2");
    await upsertReconciliationObligations([
      { fazendaId: farmId, scope: "agenda-v2" },
    ]);
    const fresh = await getObligation(farmId, "agenda-v2");

    const deleted = await deleteReconciliationObligationIfGenerationMatches(
      stale!.key,
      stale!.generation_id,
    );
    expect(deleted).toBe(false);
    expect((await getObligation(farmId, "agenda-v2"))?.generation_id).toBe(
      fresh?.generation_id,
    );
  });

  it("list isola obrigacoes por fazenda (secao 15)", async () => {
    await upsertReconciliationObligations([
      { fazendaId: farmId, scope: "factual" },
      { fazendaId: otherFarmId, scope: "factual" },
    ]);

    const farmA = await listReconciliationObligations(farmId);
    const farmB = await listReconciliationObligations(otherFarmId);
    expect(farmA.map((o) => o.fazenda_id)).toEqual([farmId]);
    expect(farmB.map((o) => o.fazenda_id)).toEqual([otherFarmId]);
  });
});

describe("sync worker reconciliation drain", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    mocks.activeFarmId = "farm-c3b-active";
    vi.stubGlobal("fetch", vi.fn());
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    await clearStores();
    await establishLocalOwnership(ownershipSession("user-c3b"));
  });

  afterEach(async () => {
    stopSyncWorker();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await clearStores();
  });

  it.each([false, true])("ACK preserva apenas versão posterior do rascunho: %s", async (newer) => {
    const animalId = "20000000-0000-4000-8000-000000000001";
    const baseline = { id: animalId, fazenda_id: farmId, identificacao: "DRAFT", sexo: "F", status: "ativo", payload: {}, revision: 1 };
    await db.state_animais.put(baseline as never);
    await db.local_animal_edit_drafts_v2.put({ user_id: "user-c3b", fazenda_id: farmId, animal_id: animalId,
      version_id: "v1", baseline: baseline as never, values: { nome: "v1" } });
    await createGesture(farmId, [{ table: "animais", action: "UPDATE", record: { id: animalId, nome: "v1" } }], {
      clientTxId: txId, clientOpIds: [opIds[0]], animalEditBaseline: baseline as never,
      animalDraftSubmission: { userId: "user-c3b", farmId, animalId, versionId: "v1" },
    });
    if (newer) await db.local_animal_edit_drafts_v2.update(["user-c3b", farmId, animalId], { version_id: "v2", values: { nome: "v2" } });
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ results: [{ op_id: opIds[0], status: "APPLIED" }] }), { status: 200 }));
    await processGesture(await loadGesture());
    const remaining = await db.local_animal_edit_drafts_v2.get(["user-c3b", farmId, animalId]);
    if (newer) {
      expect(remaining).toMatchObject({ version_id: "v2", values: { nome: "v2" }, baseline: { nome: "v1", revision: 2 } });
      await db.state_animais.update(animalId, { revision: 2 });
      const nextTx = await createGesture(farmId, [{ table: "animais", action: "UPDATE", record: { id: animalId, nome: "v2" } }], {
        animalEditBaseline: remaining!.baseline,
        animalDraftSubmission: { userId: "user-c3b", farmId, animalId, versionId: "v2" },
      });
      expect((await db.queue_ops.where("client_tx_id").equals(nextTx).first())?.expected_revision).toBe(2);
    }
    else expect(remaining).toBeUndefined();
    expect((await loadGesture()).status).toBe("DONE");
  });

  it.each(["v1", "v2"])("ACK de %s remove só a versão enviada e preserva a concorrente", async selected => {
    const animalId = "20000000-0000-4000-8000-000000000001";
    const baseline = { id: animalId, fazenda_id: farmId, identificacao: "DRAFT", sexo: "F", status: "ativo", payload: {}, revision: 1 };
    const first = { user_id: "user-c3b", fazenda_id: farmId, animal_id: animalId, version_id: "v1", baseline: baseline as never, values: { nome: "A" } };
    const second = { ...first, version_id: "v2", values: { nome: "B" } };
    await db.state_animais.put(baseline as never);
    await db.local_animal_edit_drafts_v2.put({ ...first, conflicts: [second] });
    await createGesture(farmId, [{ table: "animais", action: "UPDATE", record: { id: animalId, nome: selected === "v1" ? "A" : "B" } }], {
      clientTxId: txId, clientOpIds: [opIds[0]], animalEditBaseline: baseline as never,
      animalDraftSubmission: { userId: "user-c3b", farmId, animalId, versionId: selected, confirmedVersions: ["v1", "v2"] },
    });
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ results: [{ op_id: opIds[0], status: "APPLIED" }] }), { status: 200 }));
    await processGesture(await loadGesture());
    const remaining = await db.local_animal_edit_drafts_v2.get(["user-c3b", farmId, animalId]);
    expect(remaining).toMatchObject({ version_id: selected === "v1" ? "v2" : "v1", values: { nome: selected === "v1" ? "B" : "A" } });
    expect(remaining?.conflicts).toBeUndefined();
    expect((await loadGesture()).status).toBe("DONE");
  });

  it.each(["network", "conflict"])("preserva ambas as versões em %s", async failure => {
    const animalId = "20000000-0000-4000-8000-000000000001";
    const baseline = { id: animalId, fazenda_id: farmId, identificacao: "DRAFT", sexo: "F", status: "ativo", payload: {}, revision: 1 };
    const first = { user_id: "user-c3b", fazenda_id: farmId, animal_id: animalId, version_id: "v1", baseline: baseline as never, values: { nome: "A" } };
    const second = { ...first, version_id: "v2", values: { nome: "B" } };
    await db.state_animais.put(baseline as never);
    await db.local_animal_edit_drafts_v2.put({ ...first, conflicts: [second] });
    await createGesture(farmId, [{ table: "animais", action: "UPDATE", record: { id: animalId, nome: "B" } }], {
      clientTxId: txId, clientOpIds: [opIds[0]], animalEditBaseline: baseline as never,
      animalDraftSubmission: { userId: "user-c3b", farmId, animalId, versionId: "v2", confirmedVersions: ["v1", "v2"] },
    });
    if (failure === "network") vi.mocked(fetch).mockRejectedValueOnce(new Error("Failed to fetch"));
    else vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ op_id: opIds[0], status: "CONFLICT", reason_code: "REVISION_CONFLICT" }] }), { status: 200 }));
    await processGesture(await loadGesture());
    const remaining = await db.local_animal_edit_drafts_v2.get(["user-c3b", farmId, animalId]);
    expect(remaining).toMatchObject({ version_id: "v1", values: { nome: "A" }, conflicts: [{ version_id: "v2", values: { nome: "B" } }] });
    if (failure === "network") {
      await recoverErroredGesturesOnce();
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3600000);
      vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ op_id: opIds[0], status: "APPLIED" }] }), { status: 200 }));
      await processGesture(await loadGesture());
      expect((await loadGesture()).status).toBe("DONE");
      expect(await db.local_animal_edit_drafts_v2.get(["user-c3b", farmId, animalId])).toMatchObject({ version_id: "v1", values: { nome: "A" } });
    }
  });

  it.each(["network", "rejection", "ack-abort"])("preserva rascunho em falha parcial: %s", async (failure) => {
    const animalId = "20000000-0000-4000-8000-000000000001";
    const baseline = { id: animalId, fazenda_id: farmId, identificacao: "DRAFT", sexo: "F", status: "ativo", payload: {}, revision: 1 };
    await db.state_animais.put(baseline as never);
    await db.local_animal_edit_drafts_v2.put({ user_id: "user-c3b", fazenda_id: farmId, animal_id: animalId,
      version_id: "v1", baseline: baseline as never, values: { nome: "v1" } });
    await createGesture(farmId, [{ table: "animais", action: "UPDATE", record: { id: animalId, nome: "v1" } }], {
      clientTxId: txId, clientOpIds: [opIds[0]], animalEditBaseline: baseline as never,
      animalDraftSubmission: { userId: "user-c3b", farmId, animalId, versionId: "v1" },
    });
    if (failure === "network") vi.mocked(fetch).mockRejectedValueOnce(new Error("Failed to fetch"));
    else vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ results: [{ op_id: opIds[0], status: failure === "rejection" ? "CONFLICT" : "APPLIED", reason_code: "REVISION_CONFLICT" }] }), { status: 200 }));
    if (failure === "ack-abort") vi.spyOn(db.queue_ops, "bulkDelete").mockRejectedValueOnce(new Error("injected"));
    await processGesture(await loadGesture());
    expect(await db.local_animal_edit_drafts_v2.get(["user-c3b", farmId, animalId])).toMatchObject({ version_id: "v1", values: { nome: "v1" } });
  });

  it("replay após resposta perdida confirma a mesma operação e remove seu rascunho", async () => {
    const animalId = "20000000-0000-4000-8000-000000000001";
    const baseline = { id: animalId, fazenda_id: farmId, identificacao: "DRAFT", sexo: "F", status: "ativo", payload: {}, revision: 1 };
    await db.state_animais.put(baseline as never);
    await db.local_animal_edit_drafts_v2.put({ user_id: "user-c3b", fazenda_id: farmId, animal_id: animalId,
      version_id: "v1", baseline: baseline as never, values: { nome: "v1" } });
    await createGesture(farmId, [{ table: "animais", action: "UPDATE", record: { id: animalId, nome: "v1" } }], {
      clientTxId: txId, clientOpIds: [opIds[0]], animalEditBaseline: baseline as never,
      animalDraftSubmission: { userId: "user-c3b", farmId, animalId, versionId: "v1" },
    });
    vi.mocked(fetch).mockRejectedValueOnce(new Error("Failed to fetch"));
    await processGesture(await loadGesture());
    expect(await db.local_animal_edit_drafts_v2.get(["user-c3b", farmId, animalId])).toBeDefined();
    await recoverErroredGesturesOnce();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3600000);
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ op_id: opIds[0], status: "APPLIED" }] }), { status: 200 }));
    await processGesture(await loadGesture());
    expect((await loadGesture()).status).toBe("DONE");
    expect(await db.local_animal_edit_drafts_v2.get(["user-c3b", farmId, animalId])).toBeUndefined();
  });

  it.each(["missing", "stale", "valid", "advanced", "terminal", "otherfarm", "network", "changed"] as const)("recupera dependência V3 apenas com evidência autorizada: %s", async scenario => {
    const domainId = "70000000-0000-4000-8000-000000000001", agendaId = "80000000-0000-4000-8000-000000000001";
    const op = { client_op_id: opIds[0], client_tx_id: txId, domain_op_id: domainId, table: "sanitario_v2", action: "INSERT" as const,
      sync_state: "BLOCKED_DEPENDENCY" as const, blocked_reason: "SANITARIO_AGENDA_NOT_FOUND", created_at: "2026-11-01",
      record: { domain: "sanitario_v2", contract_version: 3, command: "reschedule_agenda", fazenda_id: farmId, client_op_id: opIds[0], client_tx_id: txId, domain_op_id: domainId, expected_revision: 1, payload: { agenda_id: agendaId, data_programada: "2026-11-12" } } };
    const result = { op_id: opIds[0], client_op_id: opIds[0], domain_op_id: domainId, status: "BLOCKED_DEPENDENCY" as const, reason_code: "SANITARIO_AGENDA_NOT_FOUND", matched: true, recorded_at: "2026-11-01" };
    const terminalId = opIds[1], terminalDomain = "70000000-0000-4000-8000-000000000002";
    const terminalResult = { op_id: terminalId, client_op_id: terminalId, domain_op_id: terminalDomain, status: "CONFLICT" as const, matched: true, recorded_at: "2026-11-01" };
    await db.queue_ops.put(op);
    if (scenario === "terminal") await db.queue_ops.put({ ...op, client_op_id: terminalId, domain_op_id: terminalDomain, sync_state: "REJECTED", record: { ...op.record, client_op_id: terminalId, domain_op_id: terminalDomain, expected_revision: 0 } });
    await db.queue_gestures.put({ client_tx_id: txId, fazenda_id: farmId, client_id: "client", status: "ERROR", created_at: "2026-11-01", operation_results: scenario === "terminal" ? [terminalResult, result] : [result] });
    await upsertReconciliationObligations([{ fazendaId: farmId, scope: "sanitario-v2", origins: [{ client_tx_id: txId, client_op_ids: [opIds[0]] }] }]);
    const maybeSingle = vi.fn(async () => {
      if (scenario === "changed") await db.queue_ops.update(opIds[0], { retry_count: 3 });
      return { data: scenario === "missing" || scenario === "network" ? null : { id: agendaId, fazenda_id: scenario === "otherfarm" ? otherFarmId : farmId, revision: scenario === "stale" ? 0 : scenario === "advanced" ? 2 : 1 }, error: scenario === "network" ? new Error("NetworkError") : null };
    });
    const query = { select: vi.fn(), eq: vi.fn(), maybeSingle }; query.select.mockReturnValue(query); query.eq.mockReturnValue(query); mocks.from.mockReturnValue(query);
    mocks.pullSanitarioV2CutoverState.mockRejectedValueOnce(new Error("SANITARIO_CONFLICT_RECONCILIATION_PENDING_OPERATION"));
    await drainReconciliationObligations(farmId);
    expect(await getObligation(farmId, "sanitario-v2")).toBeDefined();
    const after = await db.queue_ops.get(opIds[0]);
    expect(after?.sync_state).toBe(["valid", "advanced"].includes(scenario) ? "PENDING" : "BLOCKED_DEPENDENCY");
    expect(after?.record).toEqual(op.record);
    expect(after?.domain_op_id).toBe(domainId);
    if (scenario === "terminal") expect(mocks.from).not.toHaveBeenCalled();
  });

  it("mantém obrigação se a sessão expirar entre o pull e a recuperação", async () => {
    await upsertReconciliationObligations([{ fazendaId: farmId, scope: "sanitario-v2" }]);
    mocks.pullSanitarioV2CutoverState.mockImplementationOnce(async () => {
      vi.mocked(supabase.auth.getSession).mockResolvedValueOnce({ data: { session: null }, error: null } as never);
    });
    await drainReconciliationObligations(farmId);
    expect(await getObligation(farmId, "sanitario-v2")).toBeDefined();
  });

  it("ACK allApplied persiste obligation factual na mesma fronteira e deriva as mesmas tabelas do pull (T1)", async () => {
    await seedWeightGesture();
    vi.mocked(fetch).mockResolvedValue(appliedResponse());

    await processGesture(await loadGesture());

    expect(await db.queue_gestures.get(txId)).toMatchObject({
      status: "DONE",
    });
    const obligation = await getObligation(farmId, "factual");
    expect(obligation).toBeDefined();

    const [, pulledTables] = vi.mocked(mocks.pullDataForFarm).mock.calls[0];
    expect(new Set(pulledTables)).toEqual(
      new Set(obligation?.tables),
    );
    expect(new Set(obligation?.tables)).toEqual(
      new Set([
        "eventos",
        "eventos_sanitario",
        "agenda_itens",
        "eventos_pesagem",
      ]),
    );
    expect(mocks.pullDataForFarm).toHaveBeenCalledWith(
      farmId,
      expect.any(Array),
      { mode: "merge" },
    );
  });

  it("F24.5B distinguishes persisted attempt, received result and committed ACK", async () => {
    await seedWeightGesture();
    let releaseResponse!: (response: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => { releaseResponse = resolve; }));
    const processing = processGesture(await loadGesture());
    await vi.waitFor(async () => {
      expect((await loadGesture()).diagnostics?.last_attempt_started_at).toBeDefined();
      expect(fetch).toHaveBeenCalledTimes(1);
    });
    expect((await loadGesture()).diagnostics?.result_received_at).toBeUndefined();
    expect((await loadGesture()).diagnostics?.ack_installed_at).toBeUndefined();
    const remove = db.queue_ops.bulkDelete.bind(db.queue_ops);
    vi.spyOn(db.queue_ops, "bulkDelete").mockImplementationOnce(async ids => {
      const diagnostic = (await loadGesture()).diagnostics;
      expect(diagnostic?.result_received_at).toBeDefined();
      expect(diagnostic?.ack_installed_at).toBeUndefined();
      return remove(ids);
    });
    releaseResponse(appliedResponse());
    await processing;
    const gesture = await loadGesture();
    const obligation = await getObligation(farmId, "factual");
    expect(gesture.diagnostics).toMatchObject({
      client_op_ids: opIds, ack_installed_at: expect.any(String),
      reconciliation: [{ key: obligation?.key, scope: "factual", generation_id: obligation?.generation_id }],
    });
    expect(obligation?.diagnostics?.origins).toEqual([{ client_tx_id: txId, client_op_ids: opIds }]);
    expect(gesture.retry_count).toBeUndefined();
  });

  it("F24.5B never records ACK when the local ACK transaction aborts", async () => {
    await seedWeightGesture();
    vi.mocked(fetch).mockResolvedValue(appliedResponse());
    vi.spyOn(db.sync_reconcile_obligations, "put").mockRejectedValueOnce(new Error("injected"));
    await processGesture(await loadGesture());
    expect((await loadGesture()).diagnostics?.result_received_at).toBeDefined();
    expect((await loadGesture()).diagnostics?.ack_installed_at).toBeUndefined();
    expect(await db.queue_ops.count()).toBe(2);
  });

  it("F24.5B persists sanitized drain failure through close/reopen of the same Dexie", async () => {
    await seedWeightGesture();
    vi.mocked(fetch).mockResolvedValue(appliedResponse());
    await processGesture(await loadGesture());
    mocks.pullDataForFarm.mockRejectedValueOnce(new Error(
      "Failed to fetch https://user:password@example.test?token=private Authorization: Bearer secret cookie=session record=payload",
    ));
    await drainReconciliationObligations(farmId);
    db.close();
    await db.open();
    const obligation = await getObligation(farmId, "factual");
    expect(obligation?.diagnostics).toMatchObject({ drain_attempts: 1,
      last_attempt_at: expect.any(String), last_error_at: expect.any(String),
      last_error: { code: "NETWORK_FAILURE", message: "Falha de rede." } });
    expect(JSON.stringify(obligation?.diagnostics)).not.toMatch(/password|private|secret|session|payload/);
    expect((await loadGesture()).diagnostics?.ack_installed_at).toBeDefined();
    expect((await loadGesture()).diagnostics?.reconciliation?.[0].completed_at).toBeUndefined();
    await drainReconciliationObligations(farmId);
    expect(await getObligation(farmId, "factual")).toBeUndefined();
    db.close();
    await db.open();
    expect((await loadGesture()).diagnostics?.reconciliation?.[0].completed_at).toBeDefined();
  });

  it("F24.5B generation race retains all origins/tables without premature completion", async () => {
    await seedWeightGesture();
    vi.mocked(fetch).mockResolvedValue(appliedResponse());
    await processGesture(await loadGesture());
    let release!: () => void;
    mocks.pullDataForFarm.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const draining = drainReconciliationObligations(farmId);
    await vi.waitFor(() => expect(release).toBeDefined());
    const newTx = "50000000-0000-4000-8000-000000000002";
    const newOp = "60000000-0000-4000-8000-000000000003";
    const animalId = "20000000-0000-4000-8000-000000000002";
    await db.state_animais.put({ id: animalId, fazenda_id: farmId, revision: 7 } as never);
    await createGesture(farmId, [{ table: "animais", action: "UPDATE",
      record: { id: animalId, observacoes: "updated" } }],
    { clientTxId: newTx, clientOpIds: [newOp] });
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({
      results: [{ op_id: newOp, status: "APPLIED" }],
    }), { status: 200 }));
    await processGesture((await db.queue_gestures.get(newTx))!);
    const generation = (await getObligation(farmId, "factual"))?.generation_id;
    release();
    await draining;
    const pending = await getObligation(farmId, "factual");
    expectPendingRaceObligation(pending, generation);
    expect((await db.queue_gestures.get(newTx))?.diagnostics?.ack_installed_at).toBeDefined();
    expect((await loadFirstReconciliationLink(newTx))?.completed_at).toBeUndefined();
    expect((await loadFirstReconciliationLink(txId))?.completed_at).toBeUndefined();
    await drainReconciliationObligations(farmId);
    expect((await loadFirstReconciliationLink(newTx))?.completed_at).toBeDefined();
    expect((await loadFirstReconciliationLink(txId))?.completed_at).toBeDefined();
  });

  it("F24.5B diagnostic write failure does not block ACK or obligation deletion", async () => {
    await seedWeightGesture();
    vi.mocked(fetch).mockResolvedValue(appliedResponse());
    const update = db.queue_gestures.update.bind(db.queue_gestures);
    vi.spyOn(db.queue_gestures, "update").mockImplementation((key, changes) => {
      if ("diagnostics" in changes) return Promise.reject(new Error("injected diagnostic storage failure")) as never;
      return update(key, changes);
    });
    await processGesture(await loadGesture());
    expect((await loadGesture()).status).toBe("DONE");
    expect(await db.queue_ops.count()).toBe(0);
    expect(await getObligation(farmId, "factual")).toBeDefined();
    await drainReconciliationObligations(farmId);
    expect(await getObligation(farmId, "factual")).toBeUndefined();
  });

  it.each([false, true])("F24.5B enriched obligation quota failure preserves functional ACK (existing=%s)", async existing => {
    if (existing) await upsertReconciliationObligations([{ fazendaId: farmId,
      scope: "factual", tables: ["animais"],
      origins: [{ client_tx_id: "previous-tx", client_op_ids: ["previous-op"] }] }]);
    const previous = await getObligation(farmId, "factual");
    await seedWeightGesture();
    vi.mocked(fetch).mockResolvedValue(appliedResponse());
    const put = db.sync_reconcile_obligations.put.bind(db.sync_reconcile_obligations);
    const attempted: ReconciliationObligation[] = [];
    vi.spyOn(db.sync_reconcile_obligations, "put").mockImplementation(value => {
      attempted.push(structuredClone(value));
      if (value.diagnostics) return Promise.reject(new DOMException(
        "Only the enriched record exceeds the available quota", "QuotaExceededError",
      )) as never;
      return put(value);
    });

    await processGesture(await loadGesture());

    expect(attempted).toHaveLength(2);
    const [enriched, minimal] = attempted;
    expect(enriched.diagnostics?.origins).toContainEqual({ client_tx_id: txId, client_op_ids: opIds });
    expect(minimal).toEqual({ ...enriched, diagnostics: undefined });
    expect(minimal).not.toHaveProperty("diagnostics");
    expect(minimal.generation_id).toBe(enriched.generation_id);
    if (previous) expect(minimal.generation_id).not.toBe(previous.generation_id);
    const persisted = await getObligation(farmId, "factual");
    expect(persisted).toEqual(minimal);
    expect(persisted?.tables).toEqual(expect.arrayContaining([
      "eventos", "eventos_pesagem", ...(existing ? ["animais"] : []),
    ]));
    expect(await db.queue_ops.count()).toBe(0);
    expect(await loadGesture()).toMatchObject({ status: "DONE", sync_result: "APPLIED" });
    expect((await loadGesture()).retry_count ?? 0).toBe(0);
    expect((await loadGesture()).next_attempt_at).toBeUndefined();
  });

  it("F24.5B functional fallback failure still aborts ACK safely", async () => {
    await seedWeightGesture();
    vi.mocked(fetch).mockResolvedValue(appliedResponse());
    const shapes: boolean[] = [];
    vi.spyOn(db.sync_reconcile_obligations, "put").mockImplementation(value => {
      shapes.push(Boolean(value.diagnostics));
      return Promise.reject(new DOMException("Storage quota unavailable", "QuotaExceededError")) as never;
    });

    await processGesture(await loadGesture());

    expect(shapes).toEqual([true, false]);
    expect(await getObligation(farmId, "factual")).toBeUndefined();
    expect(await db.queue_ops.count()).toBe(2);
    expect((await loadGesture()).status).not.toBe("DONE");
    expect((await loadGesture()).diagnostics?.ack_installed_at).toBeUndefined();
    expect((await loadGesture()).retry_count).toBe(1);
  });

  it("F24.5B recovers an actual Dexie diagnostic clone error inside the ACK transaction", async () => {
    await seedWeightGesture();
    vi.mocked(fetch).mockResolvedValue(appliedResponse());
    const put = db.sync_reconcile_obligations.put.bind(db.sync_reconcile_obligations);
    vi.spyOn(db.sync_reconcile_obligations, "put").mockImplementation(value =>
      put(value.diagnostics ? { ...value, diagnostics: {
        ...value.diagnostics, nonCloneable: () => undefined,
      } } as ReconciliationObligation : value));

    await processGesture(await loadGesture());

    expect(await loadGesture()).toMatchObject({ status: "DONE", sync_result: "APPLIED" });
    expect((await loadGesture()).retry_count ?? 0).toBe(0);
    expect(await db.queue_ops.count()).toBe(0);
    expect(await getObligation(farmId, "factual")).toBeDefined();
    expect((await getObligation(farmId, "factual"))?.diagnostics).toBeUndefined();
  });

  it("F24.5B legacy obligation and gesture without metadata remain valid", async () => {
    await seedWeightGesture();
    expect((await loadGesture()).diagnostics).toBeUndefined();
    await upsertReconciliationObligations([{ fazendaId: farmId, scope: "factual", tables: ["eventos"] }]);
    await drainReconciliationObligations(farmId);
    expect(await getObligation(farmId, "factual")).toBeUndefined();
    expect((await loadGesture()).diagnostics).toBeUndefined();
  });

  it("F24.5B exports only requested farm and refuses incompatible ownership", async () => {
    await seedWeightGesture();
    vi.mocked(fetch).mockResolvedValue(appliedResponse());
    await processGesture(await loadGesture());
    await db.queue_gestures.put({ ...(await loadGesture()), client_tx_id: "other-tx", fazenda_id: otherFarmId });
    const { blob } = await exportSyncDiagnostics(farmId);
    const text = await blob.text();
    const data = JSON.parse(text);
    expect(data.baseline).toBe("UNKNOWN");
    expect(data.gestures).toHaveLength(1);
    expect(data.obligations).toHaveLength(1);
    expect(text).not.toMatch(/other-tx|token-c3b|before_snapshot|pesoKg/);
    // Use the actual persisted singleton key, without adopting any pending work.
    await db.local_ownership.toCollection().modify({ owner_user_id: "different-owner" });
    await expect(exportSyncDiagnostics(farmId)).rejects.toThrow();
    expect((await loadGesture()).status).toBe("DONE");
  });

  it("INSERT animal APPLIED inclui animais na obligation mesmo se o pull falhar", async () => {
    const animalId = "20000000-0000-4000-8000-000000000001";
    await createGesture(farmId, [{ table: "animais", action: "INSERT", record: {
      id: animalId, identificacao: "J06-TEST", sexo: "F", status: "ativo", payload: {},
    } }], { clientTxId: txId, clientOpIds: [opIds[0]] });
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ results: [{ op_id: opIds[0], status: "APPLIED" }] }), { status: 200 }));
    mocks.pullDataForFarm.mockRejectedValueOnce(new Error("Failed to fetch"));
    await processGesture(await loadGesture());
    expect(await loadGesture()).toMatchObject({ status: "DONE", sync_result: "APPLIED" });
    expect(await getObligation(farmId, "factual")).toMatchObject({ tables: expect.arrayContaining(["animais", "agenda_itens"]) });
    expect(mocks.pullDataForFarm).toHaveBeenCalledWith(farmId, expect.arrayContaining(["animais"]), expect.anything());
  });

  it("UPDATE animais APPLIED inclui snapshot CAS na obligation e drena com merge em fazenda nao ativa", async () => {
    mocks.activeFarmId = otherFarmId;
    const otherTx = "other-farm-pending";
    await db.queue_gestures.put({ client_tx_id: otherTx, fazenda_id: otherFarmId,
      client_id: "other-client", status: "PENDING", created_at: new Date().toISOString() });
    const otherBefore = await db.queue_gestures.get(otherTx);
    const animalId = "20000000-0000-4000-8000-000000000001";
    await db.state_animais.put({ id: animalId, fazenda_id: farmId, revision: 7 } as never);
    await createGesture(farmId, [
      { table: "animais", action: "UPDATE", record: { id: animalId, observacoes: "updated" } },
    ], { clientTxId: txId, clientOpIds: [opIds[0]] });
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({
      results: [{ op_id: opIds[0], status: "APPLIED" }],
    }), { status: 200 }));
    // Failure of the immediate post-ACK pull must retain the complete obligation.
    mocks.pullDataForFarm.mockRejectedValueOnce(new Error("Failed to fetch"));

    await processGesture(await loadGesture());

    expect(await getObligation(farmId, "factual")).toMatchObject({
      tables: expect.arrayContaining(["animais", "agenda_itens"]),
    });
    expect(await db.queue_gestures.get(txId)).toMatchObject({ status: "DONE" });
    expect(await db.queue_ops.toArray()).toEqual([]);
    mocks.pullDataForFarm.mockClear();
    await drainReconciliationObligations(farmId);
    expect(mocks.pullDataForFarm).toHaveBeenCalledWith(farmId,
      expect.arrayContaining(["animais", "agenda_itens"]), { mode: "merge" });
    expect(await getObligation(farmId, "factual")).toBeUndefined();
    expect((await loadGesture()).diagnostics?.reconciliation?.[0].completed_at).toBeDefined();
    expect(await db.queue_gestures.get(otherTx)).toEqual(otherBefore);
  });

  it("falha na escrita da obligation aborta o ACK terminal (secao 17)", async () => {
    await seedWeightGesture();
    vi.mocked(fetch).mockResolvedValue(appliedResponse());
    vi.spyOn(db.sync_reconcile_obligations, "put").mockRejectedValueOnce(
      new Error("OBLIGATION_WRITE_INJECTED_FAILURE"),
    );

    await processGesture(await loadGesture());

    const gesture = await db.queue_gestures.get(txId);
    expect(gesture?.status).not.toBe("DONE");
    expect(await db.queue_ops.where("client_tx_id").equals(txId).count()).toBe(
      2,
    );
    expect(await listReconciliationObligations(farmId)).toHaveLength(0);
  });

  it("pull pos-ACK falhou: gesture permanece DONE e obligation permanece (T3/T12)", async () => {
    await seedWeightGesture();
    vi.mocked(fetch).mockResolvedValue(appliedResponse());
    mocks.pullDataForFarm.mockRejectedValueOnce(new Error("Failed to fetch"));

    await processGesture(await loadGesture());

    expect(await db.queue_gestures.get(txId)).toMatchObject({
      status: "DONE",
    });
    expect(await getObligation(farmId, "factual")).toBeDefined();
    expect(await db.queue_ops.where("client_tx_id").equals(txId).count()).toBe(
      0,
    );
  });

  it("obligation persistida sobrevive a crash e e drenada no restart (T2/T4/T8)", async () => {
    await upsertReconciliationObligations([
      {
        fazendaId: farmId,
        scope: "factual",
        tables: ["eventos", "eventos_pesagem"],
      },
    ]);
    const seeded = await getObligation(farmId, "factual");

    await drainReconciliationObligations(farmId);

    expect(mocks.pullDataForFarm).toHaveBeenCalledWith(
      farmId,
      ["eventos", "eventos_pesagem"],
      { mode: "merge" },
    );
    expect(
      await deleteReconciliationObligationIfGenerationMatches(
        seeded!.key,
        seeded!.generation_id,
      ),
    ).toBe(false);
    expect(await listReconciliationObligations(farmId)).toHaveLength(0);
  });

  it("falha de rede no drain preserva a obligation (T3/T5)", async () => {
    await upsertReconciliationObligations([
      { fazendaId: farmId, scope: "factual", tables: ["eventos"] },
    ]);
    mocks.pullDataForFarm.mockRejectedValueOnce(new Error("NetworkError"));

    await drainReconciliationObligations(farmId);

    expect(await getObligation(farmId, "factual")).toBeDefined();
  });

  it("drain sanitario-v2 executa cutover e agenda-v2 executa pullSanitarioAgendaV2", async () => {
    await upsertReconciliationObligations([
      { fazendaId: farmId, scope: "sanitario-v2" },
      { fazendaId: farmId, scope: "agenda-v2" },
    ]);

    await drainReconciliationObligations(farmId);

    expect(mocks.pullSanitarioV2CutoverState).toHaveBeenCalledWith(farmId);
    expect(mocks.pullSanitarioAgendaV2).toHaveBeenCalledWith(farmId);
    expect(await listReconciliationObligations(farmId)).toHaveLength(0);
  });

  it("drain reproduction executa pullReproductionDiagnosisState", async () => {
    await upsertReconciliationObligations([
      { fazendaId: farmId, scope: "reproduction" },
    ]);

    await drainReconciliationObligations(farmId);

    expect(mocks.pullReproductionDiagnosisState).toHaveBeenCalledWith(farmId);
    expect(await listReconciliationObligations(farmId)).toHaveLength(0);
  });

  it("novo ACK durante o drain nao e apagado pelo drain antigo (T13)", async () => {
    await upsertReconciliationObligations([
      { fazendaId: farmId, scope: "factual", tables: ["eventos"] },
    ]);
    const stale = await getObligation(farmId, "factual");

    let releasePull!: () => void;
    const gate = new Promise<void>((resolve) => {
      releasePull = resolve;
    });
    mocks.pullDataForFarm.mockImplementationOnce(() => gate);

    const drainPromise = drainReconciliationObligations(farmId);
    await flushMicrotasks();

    expect(await getObligation(farmId, "factual")).toMatchObject({
      generation_id: stale?.generation_id,
    });
    expect(mocks.pullDataForFarm).toHaveBeenCalledWith(farmId, ["eventos"], {
      mode: "merge",
    });

    await upsertReconciliationObligations([
      { fazendaId: farmId, scope: "factual", tables: ["agenda_itens"] },
    ]);
    const fresh = await getObligation(farmId, "factual");
    releasePull();
    await drainPromise;

    expect((await getObligation(farmId, "factual"))?.generation_id).toBe(
      fresh?.generation_id,
    );
    expect(fresh?.generation_id).not.toBe(stale?.generation_id);
  });

  it("drains concorrentes sem Web Locks nao corrompem estado (T14)", async () => {
    await upsertReconciliationObligations([
      { fazendaId: farmId, scope: "factual", tables: ["eventos"] },
    ]);

    await Promise.all([
      drainReconciliationObligations(farmId),
      drainReconciliationObligations(farmId),
    ]);

    expect(mocks.pullDataForFarm).toHaveBeenCalledTimes(1);
    expect(await listReconciliationObligations(farmId)).toHaveLength(0);
  });

  it("farm switch: obligation da fazenda A permanece enquanto B e ativa (T7/T16)", async () => {
    await upsertReconciliationObligations([
      { fazendaId: farmId, scope: "factual", tables: ["eventos"] },
    ]);

    await drainReconciliationObligations(otherFarmId);

    expect(mocks.pullDataForFarm).not.toHaveBeenCalled();
    expect(await getObligation(farmId, "factual")).toBeDefined();
  });

  it("drain da fazenda ativa mantem replace", async () => {
    mocks.activeFarmId = farmId;
    await upsertReconciliationObligations([
      { fazendaId: farmId, scope: "factual", tables: ["eventos"] },
    ]);

    await drainReconciliationObligations(farmId);

    expect(mocks.pullDataForFarm).toHaveBeenCalledWith(farmId, ["eventos"], {
      mode: "replace",
    });
    expect(await getObligation(farmId, "factual")).toBeUndefined();
  });

  it("listener online: start/stop/start nao acumula wake-up e drena obrigacao (T6/T15)", async () => {
    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");
    const activeFarm = mocks.activeFarmId;

    await upsertReconciliationObligations([
      { fazendaId: activeFarm, scope: "factual", tables: ["eventos"] },
    ]);
    startSyncWorker();
    await vi.waitFor(() => {
      expect(mocks.pullDataForFarm).toHaveBeenCalledTimes(1);
    });
    // Startup drain drena a primeira obrigacao.
    await vi.waitFor(async () => expect(await listReconciliationObligations(activeFarm)).toHaveLength(0));

    await upsertReconciliationObligations([
      { fazendaId: activeFarm, scope: "factual", tables: ["eventos"] },
    ]);
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => {
      expect(mocks.pullDataForFarm).toHaveBeenCalledTimes(4);
    });
    // Reconnect retoma a obrigacao persistida.
    await vi.waitFor(async () => expect(await listReconciliationObligations(activeFarm)).toHaveLength(0));

    stopSyncWorker();
    expect(removeSpy).toHaveBeenCalledWith("online", expect.any(Function));

    await upsertReconciliationObligations([
      { fazendaId: activeFarm, scope: "factual", tables: ["eventos"] },
    ]);
    startSyncWorker();
    await vi.waitFor(() => {
      expect(mocks.pullDataForFarm).toHaveBeenCalledTimes(5);
    });
    expect(addSpy).toHaveBeenCalledWith("online", expect.any(Function));
    // Startup drain do segundo start drena a obrigacao recriada.

    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(mocks.pullDataForFarm).toHaveBeenCalledTimes(7));
    // Cada reconexão atualiza localização e estoque uma vez, mesmo sem escrita local.
    for (const table of ["insumo_movimentacoes", "lotes"]) {
      expect(mocks.pullDataForFarm.mock.calls.filter(
        ([farm, tables]) => farm === activeFarm && tables?.includes(table),
      )).toHaveLength(2);
    }
  });
});
