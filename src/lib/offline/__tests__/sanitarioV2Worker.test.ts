/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({
        data: {
          session: {
            access_token: "sanitario-worker-token",
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            user: { id: "user-san-v2-worker" },
          },
        },
        error: null,
      })),
      refreshSession: vi.fn(async () => ({
        data: { session: null },
        error: new Error("refresh should not run"),
      })),
    },
  },
}));

vi.mock("../pull", () => ({
  DEFAULT_REMOTE_TABLES: [],
  pullDataForFarm: vi.fn(async () => undefined),
  pullInitialData: vi.fn(async () => undefined),
  pullSanitarioAgendaV2: vi.fn(async () => undefined),
  pullSanitarioV2CutoverState: vi.fn(async () => undefined),
}));

vi.mock("@/lib/telemetry/pilotMetrics", () => ({
  trackPilotMetric: vi.fn(async () => undefined),
  flushPilotMetrics: vi.fn(async () => undefined),
}));

import { db } from "../db";
import { supabase } from "@/lib/supabase";
import { setActiveFarmId } from "@/lib/storage";
import { retryRejectedOperation } from "../ops";
import { computeLotBalance } from "@/pages/Insumos/helpers/buildInventoryViewModel";
import { upsertReconciliationObligations } from "../reconciliationObligations";
import { establishLocalOwnership } from "../ownership";
import { pullDataForFarm, pullSanitarioAgendaV2, pullSanitarioV2CutoverState } from "../pull";
import {
  mapOperationForSync,
  processGesture,
  recoverBlockedSanitarioV2Operations,
  recoverStaleSyncingGesturesOnce,
} from "../syncWorker";
import type {
  Gesture,
  Operation,
  SanitarioSyncV2Command,
  SyncOperationResult,
} from "../types";

const ownershipSession = (userId: string) =>
  ({ user: { id: userId } }) as Parameters<typeof establishLocalOwnership>[0];

const FAZENDA_ID = "farm-san-v2-worker";
const CLIENT_ID = "client-san-v2-worker";
const USER_ID = "user-san-v2-worker";

async function seedGesture(
  commands: SanitarioSyncV2Command[],
  suffix = "default",
) {
  const createdAt = "2026-07-30T12:00:00.000Z";
  const gesture: Gesture = {
    client_tx_id: `tx-san-v2-${suffix}`,
    fazenda_id: FAZENDA_ID,
    client_id: CLIENT_ID,
    status: "PENDING",
    created_at: createdAt,
  };
  const ops: Operation[] = commands.map((command, index) => ({
    client_op_id: `op-${suffix}-${index}`,
    client_tx_id: gesture.client_tx_id,
    op_order: index,
    table: "sanitario_v2_probe",
    action: "UPDATE",
    record: {
      domain: "sanitario_v2",
      command,
      client_op_id: `op-${suffix}-${index}`,
      client_tx_id: gesture.client_tx_id,
      domain_op_id: `domain-${suffix}-${index}`,
      contract_version: 2,
      payload: {},
    },
    domain_op_id: `domain-${suffix}-${index}`,
    created_at: createdAt,
  }));

  await db.queue_gestures.add(gesture);
  await db.queue_ops.bulkAdd(ops);
  return { gesture, ops };
}

function respondWith(results: SyncOperationResult[]) {
  vi.mocked(fetch).mockResolvedValue(
    new Response(JSON.stringify({ results }), { status: 200 }),
  );
}

async function loadGesture(clientTxId: string) {
  const gesture = await db.queue_gestures.get(clientTxId);
  if (!gesture) throw new Error(`Gesture ${clientTxId} not found`);
  return gesture;
}

describe("sanitario_v2 canonical worker/reconcile", () => {
  it("remove somente projeção otimista de criação recusada por conflito individual", async () => {
    const { gesture, ops } = await seedGesture(["create_agenda"], "open-identity-conflict");
    const agendaId = "agenda-open-identity-conflict";
    await db.ops_sanitario_agenda_v2.put({ id: agendaId, fazenda_id: FAZENDA_ID, domain_op_id: ops[0].domain_op_id, status: "programada", data_programada: "2026-05-10", metadata: { target: { scope: "animal" } } } as never);
    await db.ops_sanitario_agenda_animais_v2.put({ agenda_id: agendaId, animal_id: "animal-a", fazenda_id: FAZENDA_ID, planned_status: "planejado", execution_evento_id: null, not_executed_reason: null, metadata: { source: "sanitary_precheck_preview_v2", targetScope: "animal", createsEvent: false }, created_at: "now", updated_at: "now" } as never);
    await db.queue_ops.update(ops[0].client_op_id, { table: "sanitario_v2", record: { ...ops[0].record, contract_version: 3, fazenda_id: FAZENDA_ID, payload: { agenda: { id: agendaId, data_programada: "2026-05-10", metadata: { target: { scope: "animal" } } }, animal_ids: ["animal-a"] } } });
    respondWith([{ op_id: ops[0].client_op_id, client_op_id: ops[0].client_op_id, domain_op_id: ops[0].domain_op_id, status: "CONFLICT", reason_code: "SANITARIO_OPEN_OBLIGATION_CONFLICT", retryable: false }]);
    await processGesture(gesture);
    expect(await db.ops_sanitario_agenda_v2.get(agendaId)).toBeUndefined();
    expect(await db.ops_sanitario_agenda_animais_v2.where("agenda_id").equals(agendaId).count()).toBe(0);
    expect((await db.queue_rejections.toArray()).filter(entry => entry.client_op_id === ops[0].client_op_id)).toHaveLength(1);
  });
  it("preserva alterações locais posteriores à criação conflitante", async () => {
    const { gesture, ops } = await seedGesture(["create_agenda"], "open-conflict-edited");
    const agendaId = "agenda-open-conflict-edited";
    await db.ops_sanitario_agenda_v2.put({ id: agendaId, fazenda_id: FAZENDA_ID, domain_op_id: ops[0].domain_op_id, status: "programada", data_programada: "2026-06-01", metadata: {} } as never);
    await db.queue_ops.update(ops[0].client_op_id, { table: "sanitario_v2", record: { ...ops[0].record, contract_version: 3, fazenda_id: FAZENDA_ID, payload: { agenda: { id: agendaId, data_programada: "2026-05-10" }, animal_ids: [] } } });
    respondWith([{ op_id: ops[0].client_op_id, client_op_id: ops[0].client_op_id, domain_op_id: ops[0].domain_op_id, status: "CONFLICT", reason_code: "SANITARIO_OPEN_OBLIGATION_CONFLICT", retryable: false }]);
    await processGesture(gesture);
    expect(await db.ops_sanitario_agenda_v2.get(agendaId)).toMatchObject({ status: "conflito_local", data_programada: "2026-06-01" });
  });
  it("preserva operação dependente vinculada pela fazenda da gesture", async () => {
    const { gesture, ops } = await seedGesture(["create_agenda"], "open-conflict-dependent");
    const agendaId = "agenda-open-conflict-dependent";
    await db.ops_sanitario_agenda_v2.put({ id: agendaId, fazenda_id: FAZENDA_ID, domain_op_id: ops[0].domain_op_id, status: "programada", metadata: {} } as never);
    await db.queue_ops.update(ops[0].client_op_id, { table: "sanitario_v2", record: { ...ops[0].record, contract_version: 3, fazenda_id: FAZENDA_ID, payload: { agenda: { id: agendaId, metadata: {} }, animal_ids: [] } } });
    await db.queue_gestures.add({ client_tx_id: "tx-dependent", fazenda_id: FAZENDA_ID, client_id: CLIENT_ID, status: "PENDING", created_at: gesture.created_at });
    await db.queue_ops.add({ client_op_id: "op-dependent", client_tx_id: "tx-dependent", table: "sanitario_v2", action: "UPDATE", record: { payload: { agenda_id: agendaId } }, created_at: gesture.created_at } as Operation);
    respondWith([{ op_id: ops[0].client_op_id, client_op_id: ops[0].client_op_id, domain_op_id: ops[0].domain_op_id, status: "CONFLICT", reason_code: "SANITARIO_OPEN_OBLIGATION_CONFLICT", retryable: false }]);
    await processGesture(gesture);
    expect(await db.ops_sanitario_agenda_v2.get(agendaId)).toMatchObject({ status: "conflito_local" });
    expect(await db.queue_ops.get("op-dependent")).toBeDefined();
  });
  it("preserva status local cancelado anterior ao conflito", async () => {
    const { gesture, ops } = await seedGesture(["create_agenda"], "open-conflict-cancelled");
    const agendaId = "agenda-open-conflict-cancelled";
    await db.ops_sanitario_agenda_v2.put({ id: agendaId, fazenda_id: FAZENDA_ID, domain_op_id: ops[0].domain_op_id, status: "cancelada", metadata: {} } as never);
    await db.queue_ops.update(ops[0].client_op_id, { table: "sanitario_v2", record: { ...ops[0].record, contract_version: 3, fazenda_id: FAZENDA_ID, payload: { agenda: { id: agendaId }, animal_ids: [] } } });
    respondWith([{ op_id: ops[0].client_op_id, client_op_id: ops[0].client_op_id, domain_op_id: ops[0].domain_op_id, status: "CONFLICT", reason_code: "SANITARIO_OPEN_OBLIGATION_CONFLICT", retryable: false }]);
    await processGesture(gesture);
    expect(await db.ops_sanitario_agenda_v2.get(agendaId)).toMatchObject({ status: "cancelada", metadata: { sync_open_identity_conflict: true } });
  });
  it("remove projeção não alterada de junho cuja cria��o foi rejeitada", async () => {
    const { gesture, ops } = await seedGesture(["create_agenda"], "june-not-enabled");
    const agendaId = "agenda-june-not-enabled";
    await db.ops_sanitario_agenda_v2.put({ id: agendaId, fazenda_id: FAZENDA_ID, domain_op_id: ops[0].domain_op_id, status: "programada", metadata: {} } as never);
    await db.queue_ops.update(ops[0].client_op_id, { table: "sanitario_v2", record: { ...ops[0].record, contract_version: 3, fazenda_id: FAZENDA_ID, payload: { agenda: { id: agendaId, metadata: {} }, animal_ids: [] } } });
    respondWith([{ op_id: ops[0].client_op_id, client_op_id: ops[0].client_op_id, domain_op_id: ops[0].domain_op_id, status: "REJECTED", reason_code: "SANITARIO_CONTEXTUAL_JUNE_NOT_ENABLED", retryable: false }]);
    await processGesture(gesture);
    expect(await db.ops_sanitario_agenda_v2.get(agendaId)).toBeUndefined();
  });
  it("preserva Agenda e fato local vinculados a uma criação conflitante", async () => {
    const { gesture, ops } = await seedGesture(["create_agenda"], "open-conflict-evidence");
    const agendaId = "agenda-open-conflict-evidence";
    await db.ops_sanitario_agenda_v2.put({ id: agendaId, fazenda_id: FAZENDA_ID, domain_op_id: ops[0].domain_op_id, status: "programada", metadata: {} } as never);
    await db.event_eventos.put({ id: "local-evidence", fazenda_id: FAZENDA_ID, dominio: "sanitario", source_task_id: agendaId } as never);
    await db.queue_ops.update(ops[0].client_op_id, { table: "sanitario_v2", record: { ...ops[0].record, contract_version: 3, fazenda_id: FAZENDA_ID, payload: { agenda: { id: agendaId } } } });
    respondWith([{ op_id: ops[0].client_op_id, client_op_id: ops[0].client_op_id, domain_op_id: ops[0].domain_op_id, status: "CONFLICT", reason_code: "SANITARIO_OPEN_OBLIGATION_CONFLICT", retryable: false }]);
    await processGesture(gesture);
    expect(await db.event_eventos.get("local-evidence")).toBeDefined();
    expect(await db.ops_sanitario_agenda_v2.get(agendaId)).toMatchObject({ status: "conflito_local", metadata: { sync_open_identity_conflict: true } });
    expect(await db.queue_ops.get(ops[0].client_op_id)).toMatchObject({ sync_state: "REJECTED" });
  });
  it("persiste obrigação ao bloquear reagendamento V3 por Agenda ausente e não rearma sem observação", async () => {
    const { gesture, ops } = await seedGesture(["reschedule_agenda"], "missing-agenda-v3");
    await db.queue_ops.update(ops[0].client_op_id, { table: "sanitario_v2", record: { ...ops[0].record, contract_version: 3, fazenda_id: FAZENDA_ID, expected_revision: 1, payload: { agenda_id: "agenda-missing", data_programada: "2026-11-12" } } });
    respondWith([{ op_id: ops[0].client_op_id, client_op_id: ops[0].client_op_id, domain_op_id: ops[0].domain_op_id, status: "BLOCKED_DEPENDENCY", reason_code: "SANITARIO_AGENDA_NOT_FOUND", retryable: false }]);
    await processGesture(gesture);
    expect(await db.queue_ops.get(ops[0].client_op_id)).toMatchObject({ sync_state: "BLOCKED_DEPENDENCY", blocked_reason: "SANITARIO_AGENDA_NOT_FOUND" });
    expect(await db.sync_reconcile_obligations.get(`${FAZENDA_ID}:sanitario-v2`)).toMatchObject({ diagnostics: { origins: [{ client_tx_id: gesture.client_tx_id, client_op_ids: [ops[0].client_op_id] }] } });
    await recoverBlockedSanitarioV2Operations("app_startup");
    expect(await db.queue_ops.get(ops[0].client_op_id)).toMatchObject({ sync_state: "BLOCKED_DEPENDENCY" });
  });
  it("não rearma reagendamento V3 por motivo não comprovado apenas pelo gatilho genérico", async () => {
    const { gesture, ops } = await seedGesture(["reschedule_agenda"], "unknown-dependency-v3");
    await db.queue_ops.update(ops[0].client_op_id, { table: "sanitario_v2", sync_state: "BLOCKED_DEPENDENCY", blocked_reason: "SANITARIO_SYNC_V2_DEPENDENCY_UNAVAILABLE", record: { ...ops[0].record, contract_version: 3, fazenda_id: FAZENDA_ID } });
    await db.queue_gestures.update(gesture.client_tx_id, { status: "ERROR", sync_result: "ERROR" });
    expect(await recoverBlockedSanitarioV2Operations("app_startup")).toBe(0);
    expect(await db.queue_ops.get(ops[0].client_op_id)).toMatchObject({ sync_state: "BLOCKED_DEPENDENCY", blocked_reason: "SANITARIO_SYNC_V2_DEPENDENCY_UNAVAILABLE" });
  });
  it.each([true, false])("preserva consequência animal no retry após ACK do Evento (sanitário=%s)", async (withSanitary) => {
    const { gesture, ops } = await seedGesture(withSanitary ? ["death_participant"] : [], "death-state-retry");
    const eventId = "death-state-event", animalId = "death-state-animal";
    const state: Operation = { client_op_id: "death-state-op", client_tx_id: gesture.client_tx_id, op_order: 1,
      table: "animais", action: "UPDATE", created_at: gesture.created_at, sync_state: "PENDING",
      death_state: { animal_id: animalId, event_id: eventId },
      record: { id: animalId, fazenda_id: FAZENDA_ID, status: "morto", client_op_id: "death-state-op" },
      before_snapshot: { id: animalId, fazenda_id: FAZENDA_ID, status: "ativo" },
    };
    // Event ACK was already committed before restart; its operation is gone.
    await db.event_eventos.put({ id: eventId, fazenda_id: FAZENDA_ID, animal_id: animalId, dominio: "obito" } as never);
    await db.state_animais.put({ ...state.record, observacoes: "edicao posterior" } as never);
    await db.queue_ops.add(state);
    vi.mocked(pullDataForFarm).mockRejectedValue(new Error("remote unavailable after ACK"));
    respondWith([
      { op_id: state.client_op_id, status: "CONFLICT", reason_code: "STATE_REVISION_CONFLICT" },
      ...ops.map(op => ({ op_id: op.client_op_id, client_op_id: op.client_op_id, domain_op_id: op.domain_op_id, status: "APPLIED" as const })),
    ]);
    await processGesture(gesture);
    expect(await db.event_eventos.get(eventId)).toMatchObject({ dominio: "obito" });
    expect(await db.state_animais.get(animalId)).toMatchObject({ observacoes: "edicao posterior" });
    expect(await db.queue_ops.get(state.client_op_id)).toMatchObject({ sync_state: "REJECTED", death_state: state.death_state });
    expect(await db.sync_reconcile_obligations.get(`${FAZENDA_ID}:factual`)).toMatchObject({ tables: expect.arrayContaining(["animais"]) });
  });
  it("preserva retirada legada ambígua para revisão após reabertura", async () => {
    const { gesture } = await seedGesture([], "withdrawal-legacy-review");
    await db.queue_ops.add({ client_op_id: "legacy-link", client_tx_id: gesture.client_tx_id, op_order: 0,
      table: "sociedade_animais", action: "UPDATE", created_at: gesture.created_at,
      record: { id: "link-legacy", fazenda_id: FAZENDA_ID, status: "encerrado", motivo_saida: "retirada_sociedade", payload: { tipo_acao: "retirada_sociedade" } },
    } as Operation);
    await processGesture(gesture);
    db.close(); await db.open();
    expect(fetch).not.toHaveBeenCalled();
    expect(await db.queue_ops.get("legacy-link")).toMatchObject({ sync_state: "BLOCKED_DEPENDENCY", blocked_reason: "WITHDRAWAL_LEGACY_REVIEW_REQUIRED" });
    expect(await loadGesture(gesture.client_tx_id)).toMatchObject({ status: "PENDING", last_error: "WITHDRAWAL_LEGACY_REVIEW_REQUIRED" });
  });

  it("aguarda todas as operações da retirada antes de reenviar o gesto", async () => {
    const { gesture } = await seedGesture([], "withdrawal-atomic-readiness");
    await db.queue_ops.bulkAdd([
      { client_op_id: "withdrawal-link", client_tx_id: gesture.client_tx_id, op_order: 0,
        table: "sociedade_animais", action: "UPDATE", created_at: gesture.created_at,
        record: { id: "link-atomic", fazenda_id: FAZENDA_ID, status: "encerrado" } },
      { client_op_id: "withdrawal-animal", client_tx_id: gesture.client_tx_id, op_order: 1,
        table: "animais", action: "UPDATE", created_at: gesture.created_at, expected_revision: 1,
        sync_state: "RETRYABLE", next_attempt_at: "2999-01-01T00:00:00.000Z",
        record: { id: "animal-atomic", fazenda_id: FAZENDA_ID, status: "retirado" } },
    ] as Operation[]);

    await processGesture(gesture);

    expect(fetch).not.toHaveBeenCalled();
    expect(await db.queue_ops.where("client_tx_id").equals(gesture.client_tx_id).count()).toBe(2);
    expect((await loadGesture(gesture.client_tx_id)).status).toBe("PENDING");
  });

  it("persiste reconciliação sanitária se pull falha após ACK da retirada", async () => {
    const { gesture } = await seedGesture([], "withdrawal-sanitary-reconcile");
    const ops = [
      { client_op_id: "withdrawal-reconcile-link", client_tx_id: gesture.client_tx_id, op_order: 0,
        table: "sociedade_animais", action: "UPDATE", created_at: gesture.created_at,
        record: { id: "link-reconcile", fazenda_id: FAZENDA_ID, status: "encerrado", motivo_saida: "retirada_sociedade", payload: { physicalRemoval: true } } },
      { client_op_id: "withdrawal-reconcile-animal", client_tx_id: gesture.client_tx_id, op_order: 1,
        table: "animais", action: "UPDATE", created_at: gesture.created_at, expected_revision: 1,
        record: { id: "animal-reconcile", fazenda_id: FAZENDA_ID, status: "retirado" } },
    ] as Operation[];
    await db.queue_ops.bulkAdd(ops);
    vi.mocked(pullSanitarioAgendaV2).mockRejectedValue(new Error("offline after ACK"));
    respondWith(ops.map(op => ({ op_id: op.client_op_id, status: "APPLIED" as const })));
    await processGesture(gesture);
    db.close(); await db.open();
    expect(await db.sync_reconcile_obligations.get(`${FAZENDA_ID}:agenda-v2`)).toBeDefined();
    expect((await loadGesture(gesture.client_tx_id)).status).toBe("DONE");
  });

  it("aguarda todas as operações do óbito antes de reenviar o gesto", async () => {
    const { gesture, ops } = await seedGesture(["death_participant"], "death-atomic-readiness");
    const animalId = "animal-atomic-readiness";
    const eventId = "event-atomic-readiness";
    await db.queue_ops.update(ops[0].client_op_id, {
      table: "sanitario_v2",
      sync_state: "RETRYABLE",
      next_attempt_at: "2999-01-01T00:00:00.000Z",
      record: { ...ops[0].record, contract_version: 3, fazenda_id: FAZENDA_ID,
        payload: { agenda_id: "agenda-atomic", animal_id: animalId, death_event_id: eventId } },
    });
    await db.queue_ops.bulkAdd([
      { client_op_id: "death-atomic-event", client_tx_id: gesture.client_tx_id, op_order: 1,
        table: "eventos", action: "INSERT", created_at: gesture.created_at,
        record: { id: eventId, fazenda_id: FAZENDA_ID, animal_id: animalId, dominio: "obito" } },
      { client_op_id: "death-atomic-state", client_tx_id: gesture.client_tx_id, op_order: 2,
        table: "animais", action: "UPDATE", created_at: gesture.created_at, expected_revision: 1,
        death_state: { animal_id: animalId, event_id: eventId },
        record: { id: animalId, fazenda_id: FAZENDA_ID, status: "morto" } },
    ] as Operation[]);

    await processGesture(gesture);

    expect(fetch).not.toHaveBeenCalled();
    expect(await db.queue_ops.where("client_tx_id").equals(gesture.client_tx_id).count()).toBe(3);
    expect((await loadGesture(gesture.client_tx_id)).status).toBe("PENDING");
  });

  it("retoma dispensa após interrupção e reabertura Dexie na fazenda original", async () => {
    const { gesture, ops } = await seedGesture(["death_participant"], "death-restart");
    const operation = { ...ops[0], record: { ...ops[0].record, contract_version: 3, fazenda_id: FAZENDA_ID,
      payload: { agenda_id: "agenda-restart", animal_id: "animal-restart", death_event_id: "death-restart" } } };
    await db.queue_ops.put(operation);
    await db.queue_gestures.update(gesture.client_tx_id, { status: "SYNCING" });
    db.close(); await db.open();
    setActiveFarmId("other-farm-after-restart");
    try {
      expect(await recoverStaleSyncingGesturesOnce()).toBe(1);
      expect(await db.queue_ops.get(operation.client_op_id)).toEqual(operation);
      respondWith([{ op_id: operation.client_op_id, client_op_id: operation.client_op_id, domain_op_id: operation.domain_op_id,
        status: "APPLIED", canonical_result: { agenda_id: "agenda-restart", outcome: "applied", replayed: true } }]);
      await processGesture(await loadGesture(gesture.client_tx_id));
      const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
      expect(body.fazenda_id).toBe(FAZENDA_ID);
      expect(body.ops[0]).toMatchObject({ client_op_id: operation.client_op_id, domain_op_id: operation.domain_op_id, fazenda_id: FAZENDA_ID });
      expect(await db.queue_ops.get(operation.client_op_id)).toBeUndefined();
      expect((await loadGesture(gesture.client_tx_id)).status).toBe("DONE");
    } finally { localStorage.clear(); }
  });

  it("auth expirada preserva comando de dispensa para retomar sem nova identidade", async () => {
    const { gesture, ops } = await seedGesture(["death_participant"], "death-expired");
    vi.mocked(supabase.auth.getSession).mockResolvedValueOnce({ data: { session: null }, error: null });
    await processGesture(gesture);
    expect(fetch).not.toHaveBeenCalled();
    expect(await db.queue_ops.get(ops[0].client_op_id)).toMatchObject({ client_op_id: ops[0].client_op_id, domain_op_id: ops[0].domain_op_id });
    expect((await loadGesture(gesture.client_tx_id)).status).not.toBe("DONE");
  });
  it.each([true, false])("preserva operação factual rejeitada enquanto consequência de óbito aguarda dependência (sanitário=%s)", async (withSanitary) => {
    const { gesture, ops } = await seedGesture(withSanitary ? ["death_participant"] : [], "death-fact-rejected");
    const eventId = "event-death-fact-rejected";
    const deathFact: Operation = {
      client_op_id: "op-death-fact-rejected", client_tx_id: gesture.client_tx_id, op_order: 1,
      table: "eventos", action: "INSERT", created_at: gesture.created_at,
      record: { id: eventId, fazenda_id: FAZENDA_ID, dominio: "obito", animal_id: "animal-death-fact-rejected" },
    };
    await db.event_eventos.put(deathFact.record as never);
    await db.queue_ops.add(deathFact);
    respondWith([
      { op_id: deathFact.client_op_id, status: "REJECTED", reason_code: "EVENT_REJECTED" },
      ...ops.map((op) => ({ op_id: op.client_op_id, client_op_id: op.client_op_id, domain_op_id: op.domain_op_id, status: "RETRYABLE" as const, reason_code: "OBITO_EVENT_DEPENDENCY" })),
    ]);
    await processGesture(gesture);
    expect(await db.event_eventos.get(eventId)).toMatchObject({ dominio: "obito" });
    expect(await db.queue_ops.get(deathFact.client_op_id)).toMatchObject({ sync_state: "REJECTED" });
    expect(await db.queue_rejections.filter(row => row.client_op_id === deathFact.client_op_id).count()).toBe(1);
  });
  it.each([true, false])("reconcilia conflito da agenda comum sem desfazer o óbito (sanitário=%s)", async (withSanitary) => {
    const { gesture, ops } = await seedGesture(withSanitary ? ["create_agenda"] : [], "death-mixed");
    const agendaId = "agenda-death-mixed";
    const eventId = "event-death-mixed";
    const animalId = "animal-death-mixed";
    const before = { id: agendaId, fazenda_id: FAZENDA_ID, animal_id: animalId, dominio: "pesagem", status: "agendado" };
    const cancellation: Operation = {
      client_op_id: "op-death-cancel", client_tx_id: gesture.client_tx_id, op_order: 1,
      table: "agenda_itens", action: "UPDATE", created_at: gesture.created_at,
      record: { ...before, status: "cancelado", client_op_id: "op-death-cancel" },
      before_snapshot: before, death_cancel: { animal_id: animalId, event_id: eventId },
    };
    await db.state_agenda_itens.put(cancellation.record as never);
    await db.event_eventos.put({ id: eventId, fazenda_id: FAZENDA_ID, animal_id: animalId, dominio: "obito" } as never);
    await db.queue_ops.add(cancellation);
    respondWith([
      ...ops.map((op) => ({ op_id: op.client_op_id, client_op_id: op.client_op_id, domain_op_id: op.domain_op_id, status: "APPLIED" as const, retryable: false })),
      { op_id: cancellation.client_op_id, status: "CONFLICT", reason_code: "OBITO_AGENDA_CONFLICT" },
    ]);
    await processGesture(gesture);
    expect(await db.event_eventos.get(eventId)).toMatchObject({ dominio: "obito" });
    expect(await db.state_agenda_itens.get(agendaId)).toMatchObject({ status: "agendado" });
    expect(await db.queue_ops.get(cancellation.client_op_id)).toMatchObject({ sync_state: "REJECTED" });
    expect(await db.queue_rejections.filter((row) => row.client_op_id === cancellation.client_op_id).count()).toBe(1);
  });
  it.each([
    { parentStatus: "REJECTED", related: true, terminal: true },
    { parentStatus: "CONFLICT", related: true, terminal: true },
    { parentStatus: "RETRYABLE", related: true, terminal: false },
    { parentStatus: "REJECTED", related: false, terminal: false },
  ] as const)("dependência de planejamento: $parentStatus related=$related", async ({ parentStatus, related, terminal }) => {
    const { gesture, ops } = await seedGesture(["create_agenda", "reschedule_agenda"], `dependency-${parentStatus}-${related}`);
    await db.queue_ops.update(ops[0].client_op_id, { record: { ...ops[0].record, fazenda_id: FAZENDA_ID, payload: { agenda: { id: "parent-agenda" } } } });
    await db.queue_ops.update(ops[1].client_op_id, { record: { ...ops[1].record, fazenda_id: FAZENDA_ID, expected_revision: 0, payload: { agenda_id: related ? "parent-agenda" : "unrelated-agenda" } } });
    respondWith([
      { op_id: ops[0].client_op_id, client_op_id: ops[0].client_op_id, domain_op_id: ops[0].domain_op_id, status: parentStatus, retryable: parentStatus === "RETRYABLE", reason_code: "PARENT_RESULT" },
      { op_id: ops[1].client_op_id, client_op_id: ops[1].client_op_id, domain_op_id: ops[1].domain_op_id, status: "BLOCKED_DEPENDENCY", retryable: false, reason_code: "SANITARIO_AGENDA_NOT_FOUND" },
    ]);
    await processGesture(gesture);
    if (terminal) {
      expect(await db.queue_ops.get(ops[1].client_op_id)).toMatchObject({
        sync_state: "REJECTED", blocked_reason: "SANITARIO_AGENDA_NOT_FOUND",
      });
      expect((await loadGesture(gesture.client_tx_id)).status).toBe("REJECTED");
      expect((await db.queue_rejections.toArray()).find(row => row.client_op_id === ops[1].client_op_id)).toMatchObject({ result_status: "REJECTED" });
      await recoverBlockedSanitarioV2Operations("reconciliation_drain");
      expect(await db.queue_ops.get(ops[1].client_op_id)).toMatchObject({ sync_state: "REJECTED" });
    } else expect(await db.queue_ops.get(ops[1].client_op_id)).toMatchObject({ sync_state: "BLOCKED_DEPENDENCY" });
  });
  it("preserva UUID da operacao na origem da obrigacao sanitaria", async () => {
    await db.sync_reconcile_obligations.clear();
    try {
      const { gesture } = await seedGesture(["create_agenda"], "c05-origin");
      respondWith([{
        op_id: "op-c05-origin-0",
        client_op_id: "op-c05-origin-0",
        domain_op_id: "domain-c05-origin-0",
        status: "APPLIED",
        retryable: false,
        canonical_entity_id: "agenda-c05-origin",
        canonical_result: { agenda_id: "agenda-c05-origin", revision: 1 },
      }]);
      await processGesture(gesture);
      const obligation = await db.sync_reconcile_obligations.get(`${FAZENDA_ID}:sanitario-v2`);
      expect(obligation?.diagnostics?.origins).toContainEqual({
        client_tx_id: "tx-san-v2-c05-origin",
        client_op_ids: ["op-c05-origin-0"],
      });
    } finally {
      await db.sync_reconcile_obligations.clear();
    }
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(pullDataForFarm).mockResolvedValue(undefined);
    vi.stubGlobal("fetch", vi.fn());
    await Promise.all([
      db.queue_gestures.clear(),
      db.queue_ops.clear(),
      db.queue_rejections.clear(),
      db.sync_reconcile_obligations.clear(),
      db.ops_sanitario_agenda_v2.clear(),
      db.ops_sanitario_agenda_animais_v2.clear(),
      db.event_eventos.clear(),
      db.event_eventos_sanitario.clear(),
      db.state_insumo_movimentacoes.clear(),
      db.state_insumo_lotes.clear(),
      db.local_ownership.clear(),
    ]);
    await establishLocalOwnership(ownershipSession(USER_ID));
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await Promise.all([
      db.queue_gestures.clear(),
      db.queue_ops.clear(),
      db.queue_rejections.clear(),
      db.sync_reconcile_obligations.clear(),
      db.ops_sanitario_agenda_v2.clear(),
      db.ops_sanitario_agenda_animais_v2.clear(),
      db.event_eventos.clear(),
      db.event_eventos_sanitario.clear(),
      db.state_insumo_movimentacoes.clear(),
      db.state_insumo_lotes.clear(),
      db.local_ownership.clear(),
    ]);
  });

  it("processa sucesso parcial por opera��o e preserva cada estado can�nico", async () => {
    const { gesture, ops } = await seedGesture(
      [
        "create_agenda",
        "apply_factual_core",
        "close_agenda",
        "replace_agenda_animals",
        "create_agenda",
      ],
      "mixed",
    );
    respondWith([
      {
        op_id: ops[0].client_op_id,
        client_op_id: ops[0].client_op_id,
        domain_op_id: ops[0].domain_op_id,
        status: "APPLIED",
        retryable: false,
        canonical_entity_id: "agenda-server",
        canonical_result: { agenda_id: "agenda-server", revision: 1 },
      },
      {
        op_id: ops[1].client_op_id,
        client_op_id: ops[1].client_op_id,
        domain_op_id: ops[1].domain_op_id,
        status: "RETRYABLE",
        retryable: true,
        reason_code: "SANITARIO_RPC_TIMEOUT",
      },
      {
        op_id: ops[2].client_op_id,
        client_op_id: ops[2].client_op_id,
        domain_op_id: ops[2].domain_op_id,
        status: "REJECTED",
        retryable: false,
        reason_code: "SANITARIO_CLOSURE_INVALID",
        reason_message: "closure rejected",
      },
      {
        op_id: ops[3].client_op_id,
        client_op_id: ops[3].client_op_id,
        domain_op_id: ops[3].domain_op_id,
        status: "CONFLICT",
        retryable: false,
        reason_code: "SANITARIO_DATABASE_CONFLICT",
        canonical_entity_id: "agenda-conflict",
        current_revision: 7,
        canonical_status: "scheduled",
      },
      {
        op_id: ops[4].client_op_id,
        client_op_id: ops[4].client_op_id,
        domain_op_id: ops[4].domain_op_id,
        status: "BLOCKED_DEPENDENCY",
        retryable: false,
        reason_code: "SANITARIO_SYNC_V2_DEPENDENCY_UNAVAILABLE",
      },
    ]);

    await processGesture(gesture);

    const remaining = await db.queue_ops
      .where("client_tx_id")
      .equals(gesture.client_tx_id)
      .sortBy("op_order");
    expect(remaining.map((op) => op.client_op_id)).toEqual([
      ops[1].client_op_id,
      ops[2].client_op_id,
      ops[3].client_op_id,
      ops[4].client_op_id,
    ]);
    expect(remaining[0]).toMatchObject({
      client_op_id: ops[1].client_op_id,
      domain_op_id: ops[1].domain_op_id,
      sync_state: "RETRYABLE",
      retry_count: 1,
      blocked_reason: "SANITARIO_RPC_TIMEOUT",
    });
    expect(Date.parse(remaining[0].next_attempt_at ?? "")).toBeGreaterThan(
      Date.now(),
    );
    expect(remaining[3]).toMatchObject({
      client_op_id: ops[4].client_op_id,
      domain_op_id: ops[4].domain_op_id,
      sync_state: "BLOCKED_DEPENDENCY",
      blocked_reason: "SANITARIO_SYNC_V2_DEPENDENCY_UNAVAILABLE",
    });

    const rejections = await db.queue_rejections.toArray();
    expect(rejections).toHaveLength(2);
    expect(rejections).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          client_op_id: ops[2].client_op_id,
          domain_op_id: ops[2].domain_op_id,
          result_status: "REJECTED",
          reason_code: "SANITARIO_CLOSURE_INVALID",
        }),
        expect.objectContaining({
          client_op_id: ops[3].client_op_id,
          domain_op_id: ops[3].domain_op_id,
          result_status: "CONFLICT",
          current_revision: 7,
          canonical_status: "scheduled",
          payload: expect.objectContaining({
            current_revision: 7,
            canonical_status: "scheduled",
          }),
        }),
      ]),
    );

    const storedGesture = await loadGesture(gesture.client_tx_id);
    expect(storedGesture.status).toBe("PENDING");
    expect(storedGesture.operation_results).toHaveLength(5);
    expect(
      storedGesture.operation_results?.find(
        (result) => result.op_id === ops[0].client_op_id,
      ),
    ).toMatchObject({
      matched: true,
      status: "APPLIED",
      domain_op_id: ops[0].domain_op_id,
      canonical_entity_id: "agenda-server",
    });
    expect(pullSanitarioV2CutoverState).toHaveBeenCalledWith(FAZENDA_ID);
    expect(await db.event_eventos.count()).toBe(0);
    expect(await db.event_eventos_sanitario.count()).toBe(0);
    expect(await db.state_insumo_movimentacoes.count()).toBe(0);
    expect(
      db.tables.some((table) => table.name.toLowerCase().includes("conform")),
    ).toBe(false);
  });

  it("honra backoff sem trocar identidade e reconcilia factual no retry aplicado", async () => {
    const { gesture, ops } = await seedGesture(["apply_factual_core"], "retry");
    respondWith([
      {
        op_id: ops[0].client_op_id,
        client_op_id: ops[0].client_op_id,
        domain_op_id: ops[0].domain_op_id,
        status: "RETRYABLE",
        retryable: true,
        reason_code: "SANITARIO_RPC_TIMEOUT",
      },
    ]);

    await processGesture(gesture);
    const deferred = await db.queue_ops.get(ops[0].client_op_id);
    expect(deferred).toMatchObject({
      client_op_id: ops[0].client_op_id,
      domain_op_id: ops[0].domain_op_id,
      retry_count: 1,
      sync_state: "RETRYABLE",
    });

    await processGesture(await loadGesture(gesture.client_tx_id));
    expect(fetch).toHaveBeenCalledTimes(1);

    await db.queue_ops.update(ops[0].client_op_id, {
      next_attempt_at: "2020-01-01T00:00:00.000Z",
    });
    respondWith([
      {
        op_id: ops[0].client_op_id,
        client_op_id: ops[0].client_op_id,
        domain_op_id: ops[0].domain_op_id,
        status: "APPLIED",
        retryable: false,
        canonical_entity_id: "event-server",
        canonical_result: {
          evento_id: "event-server",
          source_sanitario_agenda_v2_id: "agenda-linked",
        },
      },
    ]);
    await processGesture(await loadGesture(gesture.client_tx_id));

    expect(fetch).toHaveBeenCalledTimes(2);
    const replayRequest = JSON.parse(
      String(vi.mocked(fetch).mock.calls[1][1]?.body),
    );
    expect(replayRequest.ops[0].client_op_id).toBe(ops[0].client_op_id);
    expect(await db.queue_ops.get(ops[0].client_op_id)).toBeUndefined();
    expect((await loadGesture(gesture.client_tx_id)).status).toBe("DONE");
    expect(pullSanitarioV2CutoverState).toHaveBeenCalledWith(FAZENDA_ID);
    expect(await db.event_eventos.count()).toBe(0);
    expect(await db.state_insumo_movimentacoes.count()).toBe(0);
  });

  it.each(["REJECTED", "CONFLICT"] as const)(
    "preserva o fato e terminaliza companion %s sem retry órfão",
    async (status) => {
      const { gesture, ops } = await seedGesture(
        ["apply_factual_core"],
        `terminal-${status}`,
      );
      const eventId = `retained-${status}`;
      await db.event_eventos.put({
        id: eventId,
        fazenda_id: FAZENDA_ID,
        dominio: "sanitario",
        payload: { dose: 2 },
      } as never);
      await db.event_eventos_sanitario.put({
        evento_id: eventId,
        fazenda_id: FAZENDA_ID,
        tipo: "vacinacao",
        dose_quantidade: 2,
      } as never);
      const companion: Operation = {
        client_op_id: `companion-${status}`,
        client_tx_id: gesture.client_tx_id,
        op_order: 1,
        table: "state_insumo_movimentacoes",
        action: "INSERT",
        record: {
          id: "movement",
          source_evento_id: eventId,
          tipo: "consumo_sanitario",
        },
        created_at: gesture.created_at,
      };
      await db.queue_ops.add(companion);
      respondWith([
        {
          op_id: ops[0].client_op_id,
          status: "REJECTED",
          reason_code: "SANITARIO_PRODUCT_CATALOG_VERSION_MISMATCH",
        },
        {
          op_id: companion.client_op_id,
          status,
          reason_code: "SANITARIO_INVENTORY_FACTUAL_OPERATION_REJECTED",
        },
      ]);
      await processGesture(gesture);
      expect(await loadGesture(gesture.client_tx_id)).toMatchObject({
        status: "REJECTED",
        sync_result: "REJECTED",
      });
      expect(
        await db.queue_ops
          .where("client_tx_id")
          .equals(gesture.client_tx_id)
          .count(),
      ).toBe(2);
      expect(
        await db.queue_rejections
          .where("client_tx_id")
          .equals(gesture.client_tx_id)
          .count(),
      ).toBe(2);
      expect(await db.event_eventos.get(eventId)).toMatchObject({
        payload: { dose: 2 },
      });
      expect(await db.event_eventos_sanitario.get(eventId)).toMatchObject({
        dose_quantidade: 2,
      });
      const rejection = await db.queue_rejections
        .filter((row) => row.client_op_id === ops[0].client_op_id)
        .first();
      await expect(retryRejectedOperation(rejection!)).rejects.toThrow(
        "SANITARIO_CLIENT_CONTRACT_OUTDATED",
      );
      const retained = await db.queue_ops
        .where("client_tx_id")
        .equals(gesture.client_tx_id)
        .sortBy("op_order");
      expect(retained.map((op) => op.sync_state)).toEqual([
        "REJECTED",
        "REJECTED",
      ]);
      expect(retained.map((op) => op.record)).toEqual([
        ops[0].record,
        companion.record,
      ]);
      expect(await db.event_eventos.get(eventId)).toMatchObject({
        payload: { dose: 2 },
      });
    },
  );

  it("retém movimento terminal sem projeção falsa após fato confirmado e permite retry explícito só do movimento", async () => {
    const { gesture, ops } = await seedGesture(["apply_factual_core"], "inventory-terminal-applied");
    const eventId = "accepted-fact";
    ops[0].record.payload = { event: { id: eventId } };
    await db.queue_ops.put(ops[0]);
    await db.event_eventos.put({ id: eventId, fazenda_id: FAZENDA_ID, dominio: "sanitario" } as never);
    const movement: Operation = { client_op_id: "terminal-stock-op", client_tx_id: gesture.client_tx_id, op_order: 1,
      table: "state_insumo_movimentacoes", action: "INSERT", record: { id: "terminal-stock", fazenda_id: FAZENDA_ID, client_tx_id: gesture.client_tx_id, client_recorded_at: gesture.created_at,
        source_evento_id: eventId, tipo: "consumo_sanitario", insumo_lote_id: "stock-lot", quantidade_base: 2 }, created_at: gesture.created_at };
    await db.queue_ops.add(movement);
    await db.state_insumo_lotes.put({ id: "stock-lot", fazenda_id: FAZENDA_ID, saldo_atual_base: 100 } as never);
    await db.state_insumo_movimentacoes.put(movement.record as never);
    vi.mocked(pullDataForFarm).mockImplementation(async (_farm, tables, options) => {
      if (!tables?.includes("insumo_lotes") || !options?.reconciliation) return;
      const rows = { insumo_movimentacoes: [], insumo_lotes: [{ id: "stock-lot", fazenda_id: FAZENDA_ID, saldo_atual_base: 100 }] };
      await options.reconciliation.select(rows);
      await db.state_insumo_lotes.bulkPut(rows.insumo_lotes as never);
    });
    respondWith([{ op_id: ops[0].client_op_id, status: "APPLIED" },
      { op_id: movement.client_op_id, status: "REJECTED", reason_code: "DB_57014" }]);
    await processGesture(gesture);
    expect(await db.queue_ops.get(ops[0].client_op_id)).toBeUndefined();
    expect(await db.queue_ops.get(movement.client_op_id)).toMatchObject({ sync_state: "REJECTED", record: movement.record });
    expect(await db.state_insumo_movimentacoes.get("terminal-stock")).toBeUndefined();
    expect(await db.event_eventos.get(eventId)).toBeDefined();
    expect(pullDataForFarm).toHaveBeenCalledWith(FAZENDA_ID, ["insumo_movimentacoes", "insumo_lotes"], expect.any(Object));
    const rejection = await db.queue_rejections.filter(row => row.client_op_id === movement.client_op_id).first();
    await retryRejectedOperation(rejection!);
    const localMovement = (await db.state_insumo_movimentacoes.get("terminal-stock"))!;
    const localLot = (await db.state_insumo_lotes.get("stock-lot"))!;
    expect(localLot.saldo_atual_base).toBe(98);
    expect(computeLotBalance(localLot, [localMovement], new Set([gesture.client_tx_id]))).toBe(98);
    expect(computeLotBalance(localLot, [localMovement], new Set())).toBe(98);
    expect((await db.queue_ops.get(movement.client_op_id))?.record).toEqual(movement.record);
    respondWith([{ op_id: movement.client_op_id, status: "REJECTED", reason_code: "DB_57014" }]);
    await processGesture(await loadGesture(gesture.client_tx_id));
    expect(await db.queue_ops.get(movement.client_op_id)).toMatchObject({ sync_state: "REJECTED" });
    expect(await db.state_insumo_movimentacoes.get("terminal-stock")).toBeUndefined();
    expect(pullDataForFarm).toHaveBeenLastCalledWith(FAZENDA_ID, ["insumo_movimentacoes", "insumo_lotes"], expect.any(Object));
    expect((await db.state_insumo_lotes.get("stock-lot"))?.saldo_atual_base).toBe(100);
    await retryRejectedOperation(rejection!);
    expect((await db.state_insumo_lotes.get("stock-lot"))?.saldo_atual_base).toBe(98);
    respondWith([{ op_id: movement.client_op_id, status: "APPLIED" }]);
    await processGesture(await loadGesture(gesture.client_tx_id));
    const retryRequest = JSON.parse(String(vi.mocked(fetch).mock.calls[2][1]?.body));
    expect(retryRequest.ops).toHaveLength(1);
    expect(retryRequest.ops[0].client_op_id).toBe(movement.client_op_id);
    expect((await loadGesture(gesture.client_tx_id)).status).toBe("DONE");
    expect(await db.event_eventos.get(eventId)).toBeDefined();
  });

  it.each([{ committed: false, coalesced: false, lateAck: false }, { committed: true, coalesced: false, lateAck: false },
    { committed: false, coalesced: true, lateAck: false }, { committed: false, coalesced: false, lateAck: true }])(
    "reconciliação de rejeição preserva reserva: %j", async ({ committed, coalesced, lateAck }) => {
    const { gesture, ops } = await seedGesture(["apply_factual_core"], `stock-reservation-${committed}`);
    ops[0].record.payload = { event: { id: "accepted" } };
    await db.queue_ops.put(ops[0]);
    const rejected: Operation = { client_op_id: "failed-stock", client_tx_id: gesture.client_tx_id, op_order: 1,
      table: "state_insumo_movimentacoes", action: "INSERT", record: { id: "failed-stock-row", fazenda_id: FAZENDA_ID,
        source_evento_id: "accepted", tipo: "consumo_sanitario", insumo_lote_id: "shared-lot" }, created_at: gesture.created_at };
    const pending: Operation = { ...rejected, client_op_id: "other-pending-stock", client_tx_id: "another-gesture",
      record: { ...rejected.record, id: "pending-row", source_evento_id: "another-fact", quantidade_base: 2, client_op_id: "other-pending-stock" } };
    await db.queue_ops.bulkAdd([rejected, pending]);
    await db.state_insumo_movimentacoes.bulkPut([rejected.record, pending.record] as never);
    if (coalesced) await upsertReconciliationObligations([{ fazendaId: FAZENDA_ID, scope: "factual", tables: ["animais"] }]);
    respondWith([{ op_id: ops[0].client_op_id, status: "APPLIED" }, { op_id: rejected.client_op_id, status: "REJECTED" }]);
    await processGesture(gesture);
    const pull = vi.mocked(pullDataForFarm).mock.calls.find(([, tables]) => tables?.includes("insumo_lotes"));
    const results = { insumo_lotes: [{ id: "shared-lot", fazenda_id: FAZENDA_ID, saldo_atual_base: committed ? 98 : 100 }],
      insumo_movimentacoes: committed ? [pending.record] : [] };
    if (lateAck) await db.queue_ops.delete(pending.client_op_id);
    expect(pull?.[2]?.reconciliation).toBeDefined();
    await pull![2]!.reconciliation!.select(results);
    expect(results.insumo_lotes[0].saldo_atual_base).toBe(98);
    if (lateAck) expect(await db.queue_ops.get(pending.client_op_id)).toBeUndefined();
    else expect(await db.queue_ops.get(pending.client_op_id)).toMatchObject({ record: pending.record });
    expect(await db.state_insumo_movimentacoes.get("pending-row")).toBeDefined();
  });

  it("reenvia somente movimento retryable após fato confirmado", async () => {
    const { gesture, ops } = await seedGesture(
      ["apply_factual_core"],
      "inventory-retry",
    );
    const movement: Operation = {
      client_op_id: "op-inventory-retry-1",
      client_tx_id: gesture.client_tx_id,
      op_order: 1,
      table: "state_insumo_movimentacoes",
      action: "INSERT",
      record: {
        id: "movement-1",
        source_evento_id: "event-1",
        tipo: "consumo_sanitario",
      },
      domain_op_id: "domain-inventory-retry-1",
      created_at: gesture.created_at,
    };
    await db.queue_ops.add(movement);
    respondWith([
      {
        op_id: ops[0].client_op_id,
        client_op_id: ops[0].client_op_id,
        domain_op_id: ops[0].domain_op_id,
        status: "APPLIED",
      },
      {
        op_id: movement.client_op_id,
        client_op_id: movement.client_op_id,
        domain_op_id: movement.domain_op_id,
        status: "RETRYABLE",
        retryable: true,
        reason_code: "SANITARIO_INVENTORY_SOURCE_LOOKUP_FAILED",
      },
    ]);

    await processGesture(gesture);
    expect(await db.queue_ops.get(ops[0].client_op_id)).toBeUndefined();
    expect(await db.queue_ops.get(movement.client_op_id)).toMatchObject({
      sync_state: "RETRYABLE",
      retry_count: 1,
    });

    await db.queue_ops.update(movement.client_op_id, {
      next_attempt_at: "2020-01-01T00:00:00.000Z",
    });
    respondWith([
      {
        op_id: movement.client_op_id,
        client_op_id: movement.client_op_id,
        domain_op_id: movement.domain_op_id,
        status: "APPLIED",
      },
    ]);
    await processGesture(await loadGesture(gesture.client_tx_id));

    const retryRequest = JSON.parse(
      String(vi.mocked(fetch).mock.calls[1][1]?.body),
    );
    expect(retryRequest.ops).toHaveLength(1);
    expect(retryRequest.ops[0]).toMatchObject({
      client_op_id: movement.client_op_id,
      table: "insumo_movimentacoes",
    });
    expect(await db.queue_ops.get(movement.client_op_id)).toBeUndefined();
    expect((await loadGesture(gesture.client_tx_id)).status).toBe("DONE");
  });

  it("mant�m depend�ncia bloqueada fora do loop autom�tico", async () => {
    const { gesture, ops } = await seedGesture(["create_agenda"], "blocked");
    respondWith([
      {
        op_id: ops[0].client_op_id,
        client_op_id: ops[0].client_op_id,
        domain_op_id: ops[0].domain_op_id,
        status: "BLOCKED_DEPENDENCY",
        retryable: false,
        reason_code: "SANITARIO_SYNC_V2_DEPENDENCY_UNAVAILABLE",
      },
    ]);

    await processGesture(gesture);
    expect((await loadGesture(gesture.client_tx_id)).status).toBe("ERROR");
    expect(await db.queue_ops.get(ops[0].client_op_id)).toMatchObject({
      sync_state: "BLOCKED_DEPENDENCY",
      domain_op_id: ops[0].domain_op_id,
    });

    await processGesture(await loadGesture(gesture.client_tx_id));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await db.queue_ops.get(ops[0].client_op_id)).toBeDefined();
  });

  it("registra conflito sem entidade e executa reconcile conservador", async () => {
    const { gesture, ops } = await seedGesture(
      ["replace_agenda_animals"],
      "conflict",
    );
    respondWith([
      {
        op_id: ops[0].client_op_id,
        client_op_id: ops[0].client_op_id,
        domain_op_id: ops[0].domain_op_id,
        status: "CONFLICT",
        retryable: false,
        reason_code: "SANITARIO_DATABASE_CONFLICT",
        current_revision: 12,
        canonical_status: "closed",
      },
    ]);

    await processGesture(gesture);

    expect(await db.queue_ops.get(ops[0].client_op_id)).toMatchObject({
      sync_state: "REJECTED",
      record: ops[0].record,
    });
    expect(await db.queue_rejections.toArray()).toEqual([
      expect.objectContaining({
        client_op_id: ops[0].client_op_id,
        domain_op_id: ops[0].domain_op_id,
        result_status: "CONFLICT",
        current_revision: 12,
        canonical_status: "closed",
      }),
    ]);
    expect(pullSanitarioV2CutoverState).toHaveBeenCalledWith(FAZENDA_ID);
    expect(await db.event_eventos.count()).toBe(0);
  });

  it("ignora resultado sem opera��o correspondente ou com ids divergentes", async () => {
    const { gesture, ops } = await seedGesture(["create_agenda"], "mismatch");
    respondWith([
      {
        op_id: "op-unknown",
        client_op_id: "op-unknown",
        domain_op_id: "domain-unknown",
        status: "APPLIED",
        retryable: false,
        canonical_entity_id: "agenda-unknown",
      },
      {
        op_id: ops[0].client_op_id,
        client_op_id: "op-divergent",
        domain_op_id: ops[0].domain_op_id,
        status: "APPLIED",
        retryable: false,
        canonical_entity_id: "agenda-divergent",
      },
    ]);

    await processGesture(gesture);

    expect(await db.queue_ops.get(ops[0].client_op_id)).toMatchObject({
      client_op_id: ops[0].client_op_id,
      domain_op_id: ops[0].domain_op_id,
      sync_state: "RETRYABLE",
      retry_count: 1,
      blocked_reason: "SYNC_RESULT_MISSING",
    });
    const audit = (await loadGesture(gesture.client_tx_id)).operation_results;
    expect(audit).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op_id: "op-unknown",
          matched: false,
          local_reason_code: "SYNC_RESULT_OP_NOT_FOUND",
        }),
        expect.objectContaining({
          op_id: ops[0].client_op_id,
          matched: false,
          local_reason_code: "SYNC_RESULT_ID_MISMATCH",
        }),
      ]),
    );
    expect(pullSanitarioV2CutoverState).not.toHaveBeenCalled();
    expect(await db.queue_rejections.count()).toBe(0);
  });

  it("deduplica auditoria e n�o cria fatos no replay de APPLIED", async () => {
    const { gesture, ops } = await seedGesture(["create_agenda"], "replay");
    const applied: SyncOperationResult = {
      op_id: ops[0].client_op_id,
      client_op_id: ops[0].client_op_id,
      domain_op_id: ops[0].domain_op_id,
      status: "APPLIED",
      retryable: false,
      canonical_entity_id: "agenda-replay",
      canonical_result: { agenda_id: "agenda-replay", revision: 1 },
    };
    respondWith([applied]);

    await processGesture(gesture);
    const firstGesture = await loadGesture(gesture.client_tx_id);
    expect(firstGesture.operation_results).toHaveLength(1);

    await db.queue_ops.add(ops[0]);
    await db.queue_gestures.update(gesture.client_tx_id, {
      status: "PENDING",
      sync_result: undefined,
      completed_at: undefined,
    });
    respondWith([applied]);
    await processGesture(await loadGesture(gesture.client_tx_id));

    const replayedGesture = await loadGesture(gesture.client_tx_id);
    expect(replayedGesture.operation_results).toHaveLength(1);
    expect(replayedGesture.operation_results?.[0]).toMatchObject({
      op_id: ops[0].client_op_id,
      domain_op_id: ops[0].domain_op_id,
      status: "APPLIED",
      matched: true,
    });
    expect(await db.queue_ops.count()).toBe(0);
    expect(await db.queue_rejections.count()).toBe(0);
    expect(await db.event_eventos.count()).toBe(0);
    expect(await db.event_eventos_sanitario.count()).toBe(0);
    expect(await db.state_insumo_movimentacoes.count()).toBe(0);
  });
  it("serializa sanitario_v2 no envelope superior e preserva identidades", async () => {
    const { ops } = await seedGesture(["create_agenda"], "wire");
    const mapped = mapOperationForSync(ops[0], FAZENDA_ID);
    expect(mapped).toMatchObject({
      domain: "sanitario_v2",
      command: "create_agenda",
      client_op_id: ops[0].client_op_id,
      client_tx_id: ops[0].client_tx_id,
      domain_op_id: ops[0].domain_op_id,
      contract_version: 2,
    });
    expect(mapped).not.toHaveProperty("table");
    expect(mapped).not.toHaveProperty("record");
  });

  it("reabre dependencia bloqueada somente por trigger explicito", async () => {
    const { gesture, ops } = await seedGesture(["create_agenda"], "recover");
    await db.queue_ops.update(ops[0].client_op_id, {
      sync_state: "BLOCKED_DEPENDENCY",
      blocked_reason: "remote_dependency",
    });
    await db.queue_gestures.update(gesture.client_tx_id, {
      status: "ERROR",
      sync_result: "ERROR",
    });

    await expect(
      recoverBlockedSanitarioV2Operations("remote_dependency_recovered"),
    ).resolves.toBe(1);
    expect(await db.queue_ops.get(ops[0].client_op_id)).toMatchObject({
      client_op_id: ops[0].client_op_id,
      domain_op_id: ops[0].domain_op_id,
      sync_state: "PENDING",
    });
    const recoveredGesture = await loadGesture(gesture.client_tx_id);
    expect(recoveredGesture.status).toBe("PENDING");
    expect(recoveredGesture.sync_result).toBeUndefined();
  });
  it("instala ACK recuperado após restart sem reenviar a escrita", async () => {
    const { gesture, ops } = await seedGesture(
      ["create_agenda"],
      "recovered-receipt",
    );
    const receipt: SyncOperationResult = {
      op_id: ops[0].client_op_id,
      client_op_id: ops[0].client_op_id,
      domain_op_id: ops[0].domain_op_id,
      status: "APPLIED",
      canonical_result: { agenda_id: "recovered-agenda", revision: 0 },
    };
    await db.queue_ops.update(ops[0].client_op_id, {
      sanitary_receipt: receipt,
      sync_state: "RECONCILE",
    });
    await processGesture(gesture);
    expect(fetch).not.toHaveBeenCalled();
    expect(await db.queue_ops.get(ops[0].client_op_id)).toBeUndefined();
    expect(await loadGesture(gesture.client_tx_id)).toMatchObject({
      status: "DONE",
      operation_results: [
        expect.objectContaining({
          canonical_result: receipt.canonical_result,
          status: "APPLIED",
        }),
      ],
    });
  });
  it("bloqueio V3.1 não é rearmado automaticamente no reconnect", async () => {
    const { gesture, ops } = await seedGesture(
      ["apply_factual_core"],
      "phase-blocked",
    );
    await db.queue_ops.update(ops[0].client_op_id, {
      sync_state: "BLOCKED_DEPENDENCY",
      blocked_reason: "SANITARIO_V3_EXECUTION_NOT_ENABLED",
    });
    await db.queue_gestures.update(gesture.client_tx_id, { status: "ERROR" });
    expect(
      await recoverBlockedSanitarioV2Operations("remote_dependency_recovered"),
    ).toBe(0);
    expect((await db.queue_ops.get(ops[0].client_op_id))?.sync_state).toBe(
      "BLOCKED_DEPENDENCY",
    );
    expect(fetch).not.toHaveBeenCalled();
  });
  it("recibo recuperado não rearma nem reaplica companion de estoque", async () => {
    const { gesture, ops } = await seedGesture(
      ["apply_factual_core"],
      "recovered-companion",
    );
    const companion: Operation = {
      client_op_id: "stock-after-crash",
      client_tx_id: gesture.client_tx_id,
      table: "state_insumo_movimentacoes",
      action: "INSERT",
      record: {
        id: "retained-stock",
        tipo: "consumo_sanitario",
        source_evento_id: "retained-fact",
      },
      created_at: gesture.created_at,
    };
    await db.queue_ops.add(companion);
    await db.queue_ops.update(ops[0].client_op_id, {
      sanitary_receipt: {
        op_id: ops[0].client_op_id,
        domain_op_id: ops[0].domain_op_id,
        status: "APPLIED",
        canonical_result: { evento_id: "retained-fact" },
      },
      sync_state: "RECONCILE",
    });
    await processGesture(gesture);
    expect(fetch).not.toHaveBeenCalled();
    expect((await db.queue_ops.get(companion.client_op_id))?.sync_state).toBe(
      "BLOCKED_DEPENDENCY",
    );
    expect(
      await recoverBlockedSanitarioV2Operations("remote_dependency_recovered"),
    ).toBe(0);
    expect(await db.state_insumo_movimentacoes.count()).toBe(0);
  });
  it("recibo recuperado preserva rejeições de irmãos sanitários e reprodutivos", async () => {
    const { gesture, ops } = await seedGesture(
      ["create_agenda", "replace_agenda_animals"],
      "receipt-with-rejections",
    );
    const rejected = {
      ...ops[1],
      sync_state: "REJECTED" as const,
      blocked_reason: "ORIGINAL_REJECTION",
    };
    const birth: Operation = {
      client_op_id: "rejected-birth",
      client_tx_id: gesture.client_tx_id,
      table: "eventos",
      action: "INSERT",
      record: { id: "birth", dominio: "reproducao" },
      sync_state: "REJECTED",
      blocked_reason: "ORIGINAL_BIRTH_REJECTION",
      created_at: gesture.created_at,
    };
    await db.queue_ops.bulkPut([rejected, birth]);
    await db.queue_ops.update(ops[0].client_op_id, {
      sanitary_receipt: {
        op_id: ops[0].client_op_id,
        domain_op_id: ops[0].domain_op_id,
        status: "APPLIED",
        canonical_result: { agenda_id: "accepted" },
      },
      sync_state: "RECONCILE",
    });
    await processGesture(gesture);
    expect(fetch).not.toHaveBeenCalled();
    expect(await db.queue_ops.get(rejected.client_op_id)).toEqual(rejected);
    expect(await db.queue_ops.get(birth.client_op_id)).toEqual(birth);
    expect((await loadGesture(gesture.client_tx_id)).status).toBe("REJECTED");
  });
  it("recibo recuperado mantém irmão genérico pendente sem fabricar retry", async () => {
    const { gesture, ops } = await seedGesture(
      ["create_agenda"],
      "receipt-with-pending",
    );
    const other: Operation = {
      client_op_id: "pending-profile",
      client_tx_id: gesture.client_tx_id,
      table: "fazendas",
      action: "UPDATE",
      record: { id: FAZENDA_ID, nome: "pending" },
      sync_state: "PENDING",
      created_at: gesture.created_at,
    };
    await db.queue_ops.add(other);
    await db.queue_ops.update(ops[0].client_op_id, {
      sanitary_receipt: {
        op_id: ops[0].client_op_id,
        domain_op_id: ops[0].domain_op_id,
        status: "APPLIED",
        canonical_result: { agenda_id: "accepted" },
      },
      sync_state: "RECONCILE",
    });
    await processGesture(gesture);
    expect(fetch).not.toHaveBeenCalled();
    expect(await db.queue_ops.get(other.client_op_id)).toEqual(other);
    expect((await loadGesture(gesture.client_tx_id)).status).toBe("PENDING");
  });

  it.each(["confirmed", "collision", "late", "dependency"])(
    "installs progressive receipt outcome=%s atomically while preserving declared evidence",
    async (outcome) => {
      const confirmed = outcome === "confirmed";
      const projectedOutcome = { confirmed: "confirmed", collision: "collision", late: "late", dependency: "collision" }[outcome];
      const { gesture, ops } = await seedGesture(
        ["apply_factual_core"],
        `v32-${confirmed}`,
      );
      const eventId = `event-v32-${confirmed}`;
      const operation = {
        ...ops[0].record,
        contract_version: 3,
        payload: {
          event: { id: eventId, payload: { sanitario_v3_progressive: true } },
          detail: { dose_quantidade: 2 },
        },
      };
      await db.queue_ops.update(ops[0].client_op_id, { record: operation });
      await db.event_eventos.put({
        id: eventId,
        fazenda_id: FAZENDA_ID,
        dominio: "sanitario",
        sanitario_v3_confirmation: "pending",
        payload: { sanitario_v3_progressive: true },
      } as never);
      await db.event_eventos_sanitario.put({
        evento_id: eventId,
        fazenda_id: FAZENDA_ID,
        sanitario_v3_confirmation: "pending",
        payload: {},
      } as never);
      respondWith([
        {
          op_id: ops[0].client_op_id,
          client_op_id: ops[0].client_op_id,
          domain_op_id: ops[0].domain_op_id,
          status: confirmed ? "APPLIED" : "CONFLICT",
          canonical_entity_id: eventId,
          reason_code: confirmed ? undefined : "SANITARIO_OBLIGATION_COLLISION",
          canonical_result: {
            evento_id: eventId,
            confirmed,
            outcome,
          },
        },
      ]);
      await processGesture(gesture);
      expect(
        (await db.event_eventos.get(eventId))?.sanitario_v3_confirmation,
      ).toBe(projectedOutcome);
      expect(
        (await db.event_eventos_sanitario.get(eventId))
          ?.sanitario_v3_confirmation,
      ).toBe(projectedOutcome);
      if (!confirmed)
        expect(await db.queue_ops.get(ops[0].client_op_id)).toMatchObject({
          sync_state: "REJECTED",
          record: operation,
        });
    },
  );
});
