/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { supabase } from "@/lib/supabase";
import { recomputeSanitaryComplianceAfterPullV2 } from "@/lib/sanitario/compliance/sanitaryComplianceV2";
import { computeLotBalance } from "@/pages/Insumos/helpers/buildInventoryViewModel";
import { db } from "../db";
import { pullDataForFarm, pullSanitarioV2CutoverState } from "../pull";

vi.mock("@/lib/supabase", () => ({ supabase: { from: vi.fn() } }));
vi.mock("@/lib/sanitario/compliance/sanitaryComplianceV2", () => ({
  recomputeSanitaryComplianceAfterPullV2: vi.fn(async () => ({
    evaluatedAt: "2026-07-30",
    rows: [],
    statuses: {},
    byAnimal: [],
    byLot: [],
    byProtocol: [],
    byItem: [],
    createsAgenda: false,
    createsEvent: false,
    createsStockMovement: false,
    createsActiveWithdrawal: false,
    allowsOperationalRelease: false,
  })),
}));

const FARM_ID = "10000000-0000-4000-8000-000000000001";
const EVENT_ID = "30000000-0000-4000-8000-000000000001";
const ANIMAL_ID = "40000000-0000-4000-8000-000000000001";
const RELATION_ID = "50000000-0000-4000-8000-000000000001";
const CREATED_AT = "2026-07-30T12:00:00.000Z";

function relation(overrides: Record<string, unknown> = {}) {
  return {
    id: RELATION_ID,
    fazenda_id: FARM_ID,
    evento_id: EVENT_ID,
    animal_id: ANIMAL_ID,
    created_at: CREATED_AT,
    ...overrides,
  };
}

function mockFrom(factory: (table: string) => never) {
  vi.mocked(supabase.from).mockImplementation(table => {
    const mock = factory(table) as { select: (columns?: string) => { eq: (column: string, value: string) => unknown } };
    if (table !== "insumo_lotes" && table !== "insumo_movimentacoes") return mock as never;
    return { select: (columns?: string) => ({ eq: (column: string, value: string) => {
      const query = mock.select(columns).eq(column, value);
      if (query && typeof query === "object" && "order" in query) return query;
      return { order: () => ({ range: async () => await query }) };
    } }) } as never;
  });
}

describe("sanitario v2 ordered pull", () => {
  it.each(["merge", "replace"] as const)("protege dispensa pendente por chave composta e reconcilia após rejeição (%s)", async (mode) => {
    const otherAnimal = crypto.randomUUID();
    const local = { agenda_id: EVENT_ID, animal_id: ANIMAL_ID, fazenda_id: FARM_ID,
      planned_status: "nao_executado", not_executed_reason: "obito:death", updated_at: CREATED_AT };
    await db.ops_sanitario_agenda_animais_v2.put(local as never);
    const pending = { client_op_id: crypto.randomUUID(), client_tx_id: crypto.randomUUID(), table: "sanitario_v2",
      action: "INSERT" as const, sync_state: "PENDING" as const, created_at: CREATED_AT,
      record: { domain: "sanitario_v2", command: "death_participant", fazenda_id: FARM_ID,
        payload: { agenda_id: EVENT_ID, animal_id: ANIMAL_ID, death_event_id: "death" } } };
    await db.queue_ops.put(pending);
    const remote = [{ ...local, planned_status: "planejado", not_executed_reason: null },
      { ...local, animal_id: otherAnimal, planned_status: "executado", not_executed_reason: null }];
    mockFrom(() => ({ select: () => ({ eq: async () => ({ data: remote, error: null }) }) }) as never);
    await pullDataForFarm(FARM_ID, ["sanitario_agenda_animais_v2"], { mode });
    expect(await db.ops_sanitario_agenda_animais_v2.get([EVENT_ID, ANIMAL_ID])).toMatchObject({ planned_status: "nao_executado", not_executed_reason: "obito:death" });
    expect(await db.ops_sanitario_agenda_animais_v2.get([EVENT_ID, otherAnimal])).toMatchObject({ planned_status: "executado" });
    expect(await db.queue_ops.get(pending.client_op_id)).toEqual(pending);
    await db.queue_ops.update(pending.client_op_id, { sync_state: "REJECTED" });
    await pullDataForFarm(FARM_ID, ["sanitario_agenda_animais_v2"], { mode });
    expect(await db.ops_sanitario_agenda_animais_v2.get([EVENT_ID, ANIMAL_ID])).toMatchObject({ planned_status: "planejado", not_executed_reason: null });
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    await Promise.all([
      db.event_eventos_animais.clear(),
      db.event_eventos.clear(),
      db.event_eventos_sanitario.clear(),
      db.ops_sanitario_agenda_v2.clear(),
      db.ops_sanitario_agenda_animais_v2.clear(),
      db.ops_sanitario_agenda_closures_v2.clear(),
      db.ops_sanitario_participacoes.clear(),
      db.ops_sanitario_participacao_operacoes.clear(),
      db.ops_sanitario_agenda_resultados.clear(),
      db.ops_sanitario_continuidade_solicitacoes.clear(),
      db.local_sanitario_participacoes.clear(),
      db.state_insumo_movimentacoes.clear(),
      db.state_insumo_lotes.clear(),
      db.state_insumos.clear(),
      db.state_insumo_apresentacoes.clear(),
      db.queue_gestures.clear(),
      db.queue_ops.clear(),
      db.state_fazenda_sanidade_config.clear(),
      db.sync_pull_cursors.clear(),
    ]);
  });

  it("instala fechamento confirmado por outro operador sem apagar comando gerencial rejeitado", async () => {
    await db.ops_sanitario_agenda_v2.put({ id: EVENT_ID, fazenda_id: FARM_ID, status: "programada" } as never);
    const pending = { client_op_id: crypto.randomUUID(), client_tx_id: crypto.randomUUID(), domain_op_id: crypto.randomUUID(), table: "sanitario_v2", action: "INSERT" as const, sync_state: "REJECTED" as const, created_at: CREATED_AT,
      record: { domain: "sanitario_v2", command: "manage_agenda", fazenda_id: FARM_ID, payload: { agenda_id: EVENT_ID, action: "prepare_close" } } };
    await db.queue_ops.put(pending);
    mockFrom(() => ({ select: () => ({ eq: async () => ({ error: null, data: [{ id: EVENT_ID, fazenda_id: FARM_ID, status: "fechada", result_revision: 1, updated_at: CREATED_AT }] }) }) }) as never);
    await pullDataForFarm(FARM_ID, ["sanitario_agenda_v2"], { mode: "merge" });
    expect((await db.ops_sanitario_agenda_v2.get(EVENT_ID))?.status).toBe("fechada");
    expect(await db.queue_ops.get(pending.client_op_id)).toEqual(pending);
  });

  it.each(["insumos", "insumo_apresentacoes", "insumo_lotes", "insumo_movimentacoes"])(
    "pagina %s antes de substituir o cache", async (table) => {
    const store = db.table("state_" + table);
    await store.put({ id: "preserved", fazenda_id: FARM_ID });
    for (const failPage of [true, false]) {
    const rows = Array.from({ length: 1001 }, (_, i) => ({ id: String(i).padStart(4, "0"), fazenda_id: FARM_ID,
      client_op_id: `stock-op-${i}`, tipo: "consumo_sanitario", quantidade_base: 1, insumo_lote_id: "stock-lot" }));
    const ranges: number[][] = [];
    mockFrom(() => {
      let start = 0, end = 999;
      const query = { select: () => query, eq: () => query, order: () => query,
        range: (first: number, last: number) => { start = first; end = last; ranges.push([first, last]); return query; },
        then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: rows.slice(start, end + 1),
          error: failPage && start > 0 ? { message: "stock page unavailable" } : null }).then(resolve) };
      return query as never;
    });
    const seen = vi.fn(async (data: Record<string, unknown[]>) => { expect(data[table]).toHaveLength(1001); return new Set<string>(); });
    const pending = pullDataForFarm(FARM_ID, [table], { mode: "replace",
      reconciliation: { stores: [], select: seen, complete: async () => {} } });
    if (failPage) { await expect(pending).rejects.toMatchObject({ message: "stock page unavailable" }); expect(await store.get("preserved")).toBeDefined(); }
    else { await pending; expect(await store.count()).toBe(1001); expect(seen).toHaveBeenCalledOnce(); }
    expect(ranges).toEqual([[0, 999], [1000, 1999]]);
    }
  });

  const stockTables = ["insumo_movimentacoes", "insumo_lotes"];
  const lot = { id: "stock", fazenda_id: FARM_ID, saldo_atual_base: 10 };
  const movement = { id: "movement", fazenda_id: FARM_ID, client_op_id: "stock-op", client_tx_id: "stock-tx",
    tipo: "ajuste_positivo", insumo_lote_id: lot.id, quantidade_base: 3 };
  function stockResponse(read: (table: string) => unknown[] | Promise<unknown[]>) {
    mockFrom((table: string) => {
      const query = { select: () => query, eq: () => query, order: () => query,
        range: async () => ({ data: await read(table), error: null }) };
      return query as never;
    });
  }

  it("recusa saldo de uma revisão posterior ao histórico e converge na nova leitura", async () => {
    await db.state_insumo_lotes.put(lot as never);
    let committed = false;
    stockResponse(table => {
      if (table === "insumo_movimentacoes") return committed ? [movement] : [];
      committed = true;
      return [{ ...lot, saldo_atual_base: 13 }];
    });
    const complete = vi.fn(async () => {});
    const read = () => pullDataForFarm(FARM_ID, stockTables, { reconciliation: {
      stores: [], select: async () => new Set(), complete,
    } });
    await expect(read()).rejects.toThrow("INVENTORY_SNAPSHOT_CHANGED");
    expect(complete).not.toHaveBeenCalled();
    expect(await db.state_insumo_lotes.get(lot.id)).toEqual(lot);
    expect(await db.state_insumo_movimentacoes.count()).toBe(0);
    await read();
    expect(complete).toHaveBeenCalledOnce();
    expect((await db.state_insumo_lotes.get(lot.id))?.saldo_atual_base).toBe(13);
    expect(await db.state_insumo_movimentacoes.count()).toBe(1);
  });

  it.each([false, true])("reconcilia saldo após rejeição auditável, projeção local=%s", async (projected) => {
    const rejected = { ...movement, id: "rejected-stock", client_op_id: "rejected-stock-op",
      tipo: "consumo_sanitario", quantidade_base: 2,
      source_evento_id: "accepted-fact" };
    await db.state_insumo_lotes.put({ ...lot, saldo_atual_base: 8 } as never);
    if (projected) await db.state_insumo_movimentacoes.put({ ...rejected, local_stock_reserved: true } as never);
    await db.queue_ops.put({ table: "state_insumo_movimentacoes", action: "INSERT", record: rejected,
      client_tx_id: rejected.client_tx_id, client_op_id: rejected.client_op_id, sync_state: "REJECTED", created_at: CREATED_AT });
    stockResponse(table => table === "insumo_movimentacoes" ? [movement] : [{ ...lot, saldo_atual_base: 13 }]);
    await pullDataForFarm(FARM_ID, stockTables);
    expect((await db.state_insumo_lotes.get(lot.id))?.saldo_atual_base).toBe(projected ? 11 : 13);
    expect(await db.state_insumo_movimentacoes.get(movement.id)).toBeDefined();
    expect(Boolean(await db.state_insumo_movimentacoes.get(rejected.id))).toBe(projected);
    expect((await db.queue_ops.get(rejected.client_op_id))?.sync_state).toBe("REJECTED");
  });

  it("descarta a leitura sanitária inteira se o estoque mudar durante o cutover", async () => {
    await db.state_insumo_lotes.put(lot as never);
    let committed = false;
    stockResponse(table => {
      if (table === "insumo_movimentacoes") return committed ? [movement] : [];
      if (table !== "insumo_lotes") return [];
      committed = true;
      return [{ ...lot, saldo_atual_base: 13 }];
    });
    const compliance = vi.mocked(recomputeSanitaryComplianceAfterPullV2);
    await expect(pullSanitarioV2CutoverState(FARM_ID)).rejects.toThrow("INVENTORY_SNAPSHOT_CHANGED");
    expect(compliance).not.toHaveBeenCalled();
    expect(await db.state_insumo_lotes.get(lot.id)).toEqual(lot);
    expect(await db.state_insumo_movimentacoes.count()).toBe(0);
    await pullSanitarioV2CutoverState(FARM_ID);
    expect((await db.state_insumo_lotes.get(lot.id))?.saldo_atual_base).toBe(13);
    expect(await db.state_insumo_movimentacoes.count()).toBe(1);
    expect(compliance).toHaveBeenCalledOnce();
  });

  it("não instala saldo antigo quando o ACK chega durante a leitura", async () => {
    await db.state_insumo_lotes.put(lot as never);
    await db.state_insumo_movimentacoes.put(movement as never);
    await db.queue_ops.put({ table: "state_insumo_movimentacoes", action: "INSERT", record: movement,
      client_tx_id: movement.client_tx_id, client_op_id: movement.client_op_id, sync_state: "PENDING", created_at: CREATED_AT });
    stockResponse(async table => {
      if (table === "insumo_movimentacoes") return [];
      await db.queue_ops.delete(movement.client_op_id);
      return [lot];
    });
    await expect(pullDataForFarm(FARM_ID, stockTables)).rejects.toThrow("INVENTORY_SNAPSHOT_CHANGED");
    expect(await db.state_insumo_movimentacoes.count()).toBe(1);
  });

  it.each([false, true])("preserva uma única projeção até o ACK, reserva sanitária=%s", async (sanitary) => {
    const op = sanitary ? { ...movement, tipo: "consumo_sanitario", quantidade_base: 2 } : movement;
    await db.state_insumo_lotes.put(lot as never);
    await db.state_insumo_movimentacoes.put(op as never);
    await db.queue_ops.put({ table: "state_insumo_movimentacoes", action: "INSERT", record: op,
      client_tx_id: op.client_tx_id, client_op_id: op.client_op_id, sync_state: "PENDING", created_at: CREATED_AT });
    const balance = sanitary ? 8 : 13;
    let accepted = !sanitary;
    stockResponse(table => table === "insumo_movimentacoes" ? (accepted ? [op] : []) :
      [{ ...lot, saldo_atual_base: accepted ? balance : 10 }]);
    const read = () => pullDataForFarm(FARM_ID, stockTables, { reconciliation: {
      stores: [], select: async rows => {
        if (!accepted) Object.assign(rows.insumo_lotes[0] as object, { saldo_atual_base: balance });
        return new Set();
      }, complete: async () => {},
    } });
    await read();
    const pending = await db.state_insumo_lotes.get(lot.id);
    expect(computeLotBalance(pending!, await db.state_insumo_movimentacoes.toArray(), new Set([op.client_tx_id]))).toBe(balance);
    expect(await db.queue_ops.get(op.client_op_id)).toBeDefined();
    accepted = true;
    await db.queue_ops.delete(op.client_op_id);
    await read();
    expect((await db.state_insumo_lotes.get(lot.id))?.saldo_atual_base).toBe(balance);
    expect(await db.state_insumo_movimentacoes.count()).toBe(1);
  });

  it("protege atualização genérica de perfil e reagendamento pendentes durante reconnect", async () => {
    const configOp = crypto.randomUUID(), scheduleOp = crypto.randomUUID(), tx = crypto.randomUUID();
    await db.state_fazenda_sanidade_config.put({ fazenda_id: FARM_ID, payload: { profile: "local" } } as never);
    await db.ops_sanitario_agenda_v2.put({
      id: EVENT_ID, fazenda_id: FARM_ID, data_programada: "2026-11-01", status: "programada",
    } as never);
    await db.queue_ops.bulkPut([
      { client_op_id: configOp, client_tx_id: tx, table: "fazenda_sanidade_config", action: "UPDATE", created_at: CREATED_AT,
        record: { fazenda_id: FARM_ID, payload: { profile: "local" } } },
      { client_op_id: scheduleOp, client_tx_id: tx, table: "sanitario_v2", action: "INSERT", created_at: CREATED_AT,
        record: { domain: "sanitario_v2", command: "reschedule_agenda", fazenda_id: FARM_ID, expected_revision: 0,
          payload: { agenda_id: EVENT_ID, data_programada: "2026-11-01" } } },
    ]);
    mockFrom((table: string) => ({
      select: () => ({ eq: async () => ({ error: null, data: table === "fazenda_sanidade_config"
        ? [{ fazenda_id: FARM_ID, payload: { profile: "remote" }, updated_at: CREATED_AT }]
        : [{ id: EVENT_ID, fazenda_id: FARM_ID, data_programada: "2026-10-01", status: "programada", updated_at: CREATED_AT }] }) }),
    }) as never);
    const tables = ["fazenda_sanidade_config", "sanitario_agenda_v2"];
    await pullDataForFarm(FARM_ID, tables, { mode: "merge" });
    expect((await db.state_fazenda_sanidade_config.get(FARM_ID))?.payload.profile).toBe("local");
    expect((await db.ops_sanitario_agenda_v2.get(EVENT_ID))?.data_programada).toBe("2026-11-01");
    expect(await db.sync_pull_cursors.get(`fazenda_sanidade_config:fazenda:${FARM_ID}`)).toBeUndefined();
    await db.queue_ops.clear();
    await pullDataForFarm(FARM_ID, tables, { mode: "merge" });
    expect((await db.state_fazenda_sanidade_config.get(FARM_ID))?.payload.profile).toBe("remote");
    expect((await db.ops_sanitario_agenda_v2.get(EVENT_ID))?.data_programada).toBe("2026-10-01");
  });
    it.each(["cutover", "standard"])(
    "%s preserva referências legadas e materializa IDs do catálogo V2",
    async (mode) => {
      const legacyId = crypto.randomUUID();
      const canonicalId = crypto.randomUUID();
      const protocol = crypto.randomUUID();
      const item = crypto.randomUUID();
      const rows = [
        {
          id: legacyId,
          fazenda_id: FARM_ID,
          protocolo_id: "legacy-protocol",
          protocol_item_version_id: "legacy-item",
          catalog_protocolo_v2_id: null,
          catalog_protocol_item_version_v2_id: null,
        },
        {
          id: canonicalId,
          fazenda_id: FARM_ID,
          protocolo_id: null,
          protocol_item_version_id: null,
          catalog_protocolo_v2_id: protocol,
          catalog_protocol_item_version_v2_id: item,
        },
      ];
      mockFrom(
        (table: string) =>
          ({
            select: () => ({
              eq: async () => ({
                data: table === "sanitario_agenda_v2" ? rows : [],
                error: null,
              }),
            }),
          }) as never,
      );
      if (mode === "cutover") await pullSanitarioV2CutoverState(FARM_ID);
      else
        await pullDataForFarm(FARM_ID, ["sanitario_agenda_v2"], {
          mode: "merge",
        });
      expect(await db.ops_sanitario_agenda_v2.get(legacyId)).toMatchObject({
        protocolo_id: "legacy-protocol",
        protocol_item_version_id: "legacy-item",
      });
      expect(await db.ops_sanitario_agenda_v2.get(canonicalId)).toMatchObject({
        protocolo_id: protocol,
        protocol_item_version_id: item,
      });
    },
  );

  it("faz merge append-only idempotente e rejeita colisao divergente", async () => {
    mockFrom(
      () =>
        ({
          select: () => ({
            eq: async () => ({ data: [relation()], error: null }),
          }),
        }) as never,
    );
    await pullDataForFarm(FARM_ID, ["eventos_animais"], { mode: "merge" });
    await pullDataForFarm(FARM_ID, ["eventos_animais"], { mode: "merge" });
    expect(await db.event_eventos_animais.count()).toBe(1);

    const canonicalCreatedAt = "2026-07-30T12:00:01.000Z";
    mockFrom(
      () =>
        ({
          select: () => ({
            eq: async () => ({
              data: [relation({ created_at: canonicalCreatedAt })],
              error: null,
            }),
          }),
        }) as never,
    );
    await pullDataForFarm(FARM_ID, ["eventos_animais"], { mode: "merge" });
    expect(await db.event_eventos_animais.get(RELATION_ID)).toMatchObject({
      created_at: canonicalCreatedAt,
    });

    mockFrom(
      () =>
        ({
          select: () => ({
            eq: async () => ({
              data: [relation({ animal_id: crypto.randomUUID() })],
              error: null,
            }),
          }),
        }) as never,
    );
    await expect(
      pullDataForFarm(FARM_ID, ["eventos_animais"], { mode: "merge" }),
    ).rejects.toThrow("SANITARIO_V2_EVENT_ANIMAL_APPEND_ONLY_VIOLATION");
    expect(await db.event_eventos_animais.count()).toBe(1);
  });

  it("preserva snapshot técnico no round-trip sem sobrescrever fato local pendente", async () => {
    const technicalSnapshot = {
      schemaVersion: "sanitario-executed-product-technical-snapshot-v2",
      eventId: EVENT_ID,
      executedProductId: "60000000-0000-4000-8000-000000000001",
      executedProductName: "Vacina",
      executedProductSnapshot: {
        productId: "60000000-0000-4000-8000-000000000001",
        catalogUpdatedAt: CREATED_AT,
      },
      executedDose: { quantity: 2, unit: "mL", basis: "animal" },
      executedRoute: "subcutanea",
      fieldEvidence: [],
      sourceRefs: [],
      limitations: ["technical_source_unavailable"],
      withdrawalSnapshot: {
        schemaVersion: "sanitario-operational-withdrawal-snapshot-v2",
        eventId: EVENT_ID,
        productId: "60000000-0000-4000-8000-000000000001",
        productCatalogUpdatedAt: CREATED_AT,
        factualReferenceAt: CREATED_AT,
        timezone: "America/Sao_Paulo",
        results: [
          {
            purpose: "meat",
            state: "calculated",
            ruleId: "70000000-0000-4000-8000-000000000001",
            sourceRef: {
              id: "80000000-0000-4000-8000-000000000001",
              version: "v1",
            },
            sourceCoverageId: "90000000-0000-4000-8000-000000000004",
            period: { value: 10, unit: "days" },
            endsOn: "2026-08-09",
            endsAt: "2026-08-10T02:59:59.999Z",
          },
        ],
        limitations: [],
      },
    };
    const remoteDetail = {
      evento_id: EVENT_ID,
      fazenda_id: FARM_ID,
      tipo: "vacinacao",
      produto_snapshot: technicalSnapshot,
      updated_at: CREATED_AT,
      deleted_at: null,
    };
    mockFrom(
      () =>
        ({
          select: () => ({
            eq: async () => ({ data: [remoteDetail], error: null }),
          }),
        }) as never,
    );

    await pullDataForFarm(FARM_ID, ["eventos_sanitario"], { mode: "merge" });
    await pullDataForFarm(FARM_ID, ["eventos_sanitario"], { mode: "merge" });
    expect(
      (await db.event_eventos_sanitario.get(EVENT_ID))?.produto_snapshot,
    ).toEqual(technicalSnapshot);

    await db.queue_ops.add({
      client_op_id: "90000000-0000-4000-8000-000000000001",
      client_tx_id: "90000000-0000-4000-8000-000000000002",
      domain_op_id: "90000000-0000-4000-8000-000000000003",
      table: "sanitario_v2",
      action: "INSERT",
      record: {
        command: "apply_factual_core",
        payload: { event: { id: EVENT_ID } },
      },
      sync_state: "PENDING",
      created_at: CREATED_AT,
    });
    const divergent = {
      ...remoteDetail,
      produto_snapshot: {
        ...technicalSnapshot,
        executedRoute: "intramuscular",
      },
    };
    mockFrom(
      (table: string) =>
        ({
          select: () => ({
            eq: async () => ({
              data: table === "eventos_sanitario" ? [divergent] : [],
              error: null,
            }),
          }),
        }) as never,
    );

    await pullSanitarioV2CutoverState(FARM_ID);
    expect(
      (await db.event_eventos_sanitario.get(EVENT_ID))?.produto_snapshot,
    ).toEqual(technicalSnapshot);
  });

  it("reconcilia na ordem agenda, alvos, fato, detalhe, animais e closure", async () => {
    await db.queue_gestures.add({
      client_tx_id: "tx-pending-before-pull",
      fazenda_id: FARM_ID,
      client_id: "client-pending-before-pull",
      status: "PENDING",
      created_at: CREATED_AT,
    });
    const calls: string[] = [];
    mockFrom((table: string) => {
      calls.push(table);
      return {
        select: () => ({
          eq: async () => ({ data: [], error: null }),
        }),
      } as never;
    });
    const compliance = await pullSanitarioV2CutoverState(FARM_ID);
    expect(calls).toEqual([
      "fazenda_sanidade_config",
      "sanitario_agenda_v2",
      "sanitario_agenda_animais_v2",
      "eventos",
      "eventos_sanitario",
      "eventos_animais",
      "insumo_movimentacoes",
      "insumo_lotes",
      "sanitario_agenda_closures_v2",
      "sanitario_participacoes",
      "sanitario_participacao_operacoes",
      "sanitario_agenda_resultados",
      "sanitario_continuidade_solicitacoes",
      "insumo_movimentacoes",
    ]);
    expect(await db.queue_gestures.get("tx-pending-before-pull")).toMatchObject(
      { status: "PENDING" },
    );
    expect(recomputeSanitaryComplianceAfterPullV2).toHaveBeenCalledOnce();
    expect(recomputeSanitaryComplianceAfterPullV2).toHaveBeenCalledWith({
      fazendaId: FARM_ID,
    });
    expect(compliance).toMatchObject({
      createsAgenda: false,
      createsEvent: false,
      createsStockMovement: false,
      createsActiveWithdrawal: false,
      allowsOperationalRelease: false,
    });
  });

  it("não grava estado parcial nem recalcula conformidade quando uma fonte factual falha", async () => {
    mockFrom(
      (table: string) =>
        ({
          select: () => ({
            eq: async () =>
              table === "eventos_sanitario"
                ? { data: null, error: { message: "detail pull failed" } }
                : {
                    data:
                      table === "eventos"
                        ? [
                            {
                              id: EVENT_ID,
                              fazenda_id: FARM_ID,
                              dominio: "sanitario",
                              updated_at: CREATED_AT,
                              deleted_at: null,
                            },
                          ]
                        : [],
                    error: null,
                  },
          }),
        }) as never,
    );

    await expect(pullSanitarioV2CutoverState(FARM_ID)).rejects.toMatchObject({
      message: "detail pull failed",
    });

    expect(await db.event_eventos.get(EVENT_ID)).toBeUndefined();
    expect(recomputeSanitaryComplianceAfterPullV2).not.toHaveBeenCalled();
  });

  it("usa cursor incremental existente e permanece idempotente", async () => {
    const gteCalls: Array<{ table: string; value: string }> = [];
    vi.mocked(recomputeSanitaryComplianceAfterPullV2).mockImplementation(
      async ({ fazendaId }) => {
        expect(fazendaId).toBe(FARM_ID);
        expect(await db.event_eventos.get(EVENT_ID)).toMatchObject({
          fazenda_id: FARM_ID,
        });
        return {
          evaluatedAt: "2026-07-30",
          rows: [],
          statuses: {},
          byAnimal: [],
          byLot: [],
          byProtocol: [],
          byItem: [],
          createsAgenda: false,
          createsEvent: false,
          createsStockMovement: false,
          createsActiveWithdrawal: false,
          allowsOperationalRelease: false,
        };
      },
    );
    mockFrom((table: string) => {
      const result =
        table === "eventos"
          ? {
              data: [
                {
                  id: EVENT_ID,
                  fazenda_id: FARM_ID,
                  dominio: "sanitario",
                  updated_at: CREATED_AT,
                  deleted_at: null,
                },
              ],
              error: null,
            }
          : { data: [], error: null };
      const query = {
        gte: (_column: string, value: string) => {
          gteCalls.push({ table, value });
          return Promise.resolve(result);
        },
        then: (resolve: (value: typeof result) => unknown) =>
          Promise.resolve(result).then(resolve),
      };
      return { select: () => ({ eq: () => query }) } as never;
    });

    await pullSanitarioV2CutoverState(FARM_ID);
    await pullSanitarioV2CutoverState(FARM_ID);

    expect(await db.event_eventos.count()).toBe(1);
    expect(gteCalls).toContainEqual({ table: "eventos", value: CREATED_AT });
    expect(recomputeSanitaryComplianceAfterPullV2).toHaveBeenCalledTimes(2);
  });

  it.each(["PENDING", "REJECTED", "BLOCKED_DEPENDENCY"] as const)(
    "preserva fato, detalhe, relação e companion contra pull (%s)",
    async (state) => {
      await db.event_eventos.put({
        id: EVENT_ID,
        fazenda_id: FARM_ID,
        dominio: "sanitario",
        deleted_at: null,
        updated_at: CREATED_AT,
      } as never);
      await db.event_eventos_sanitario.put({
        evento_id: EVENT_ID,
        fazenda_id: FARM_ID,
        tipo: "vacinacao",
        produto: "Histórico externo",
        payload: {},
        client_id: "client-local",
        client_op_id: "90000000-0000-4000-8000-000000000004",
        client_tx_id: "90000000-0000-4000-8000-000000000002",
        client_recorded_at: CREATED_AT,
        server_received_at: CREATED_AT,
        created_at: CREATED_AT,
        updated_at: CREATED_AT,
        deleted_at: null,
      } as never);
      await db.event_eventos_animais.put(relation());
      await db.state_insumo_movimentacoes.put({
        id: EVENT_ID,
        fazenda_id: FARM_ID,
        insumo_id: "60000000-0000-4000-8000-000000000001",
        insumo_lote_id: "70000000-0000-4000-8000-000000000001",
        tipo: "consumo_sanitario",
        quantidade_base: 2,
        unidade_base: "ml",
        occurred_at: CREATED_AT,
        source_evento_id: EVENT_ID,
        source_evento_dominio: "sanitario",
        animal_id: ANIMAL_ID,
        rebanho_lote_id: null,
        pasto_id: null,
        observacoes: null,
        payload: {},
        client_id: "client-local",
        client_op_id: "90000000-0000-4000-8000-000000000005",
        client_tx_id: "90000000-0000-4000-8000-000000000002",
        client_recorded_at: CREATED_AT,
        server_received_at: CREATED_AT,
        created_at: CREATED_AT,
        updated_at: CREATED_AT,
        deleted_at: null,
      });
      await db.queue_ops.add({
        client_op_id: "90000000-0000-4000-8000-000000000001",
        client_tx_id: "90000000-0000-4000-8000-000000000002",
        domain_op_id: "90000000-0000-4000-8000-000000000003",
        table: "sanitario_v2",
        action: "INSERT",
        record: {
          command: "apply_factual_core",
          payload: { event: { id: EVENT_ID } },
        },
        sync_state: state,
        created_at: CREATED_AT,
      });
      await db.queue_ops.add({
        client_op_id: "90000000-0000-4000-8000-000000000005",
        client_tx_id: "90000000-0000-4000-8000-000000000002",
        domain_op_id: "90000000-0000-4000-8000-000000000006",
        table: "state_insumo_movimentacoes",
        action: "INSERT",
        record: { source_evento_id: EVENT_ID },
        sync_state: state,
        created_at: CREATED_AT,
      });
      mockFrom(
        (table: string) =>
          ({
            select: () => ({
              eq: async () => ({
                data:
                  table === "eventos"
                    ? [
                        {
                          id: EVENT_ID,
                          fazenda_id: FARM_ID,
                          dominio: "sanitario",
                          deleted_at: "2026-07-31T12:00:00.000Z",
                          updated_at: "2026-07-31T12:00:00.000Z",
                        },
                      ]
                    : table === "eventos_sanitario"
                      ? [
                          {
                            evento_id: EVENT_ID,
                            fazenda_id: FARM_ID,
                            deleted_at: "2026-07-31T12:00:00.000Z",
                            updated_at: "2026-07-31T12:00:00.000Z",
                          },
                        ]
                      : table === "eventos_animais"
                        ? [relation({ animal_id: crypto.randomUUID() })]
                        : table === "insumo_movimentacoes"
                          ? [
                              {
                                id: EVENT_ID,
                                fazenda_id: FARM_ID,
                                source_evento_id: EVENT_ID,
                                deleted_at: "2026-07-31T12:00:00.000Z",
                                updated_at: "2026-07-31T12:00:00.000Z",
                              },
                            ]
                          : [],
                error: null,
              }),
            }),
          }) as never,
      );

      await pullSanitarioV2CutoverState(FARM_ID);

      expect(await db.event_eventos.get(EVENT_ID)).toMatchObject({
        deleted_at: null,
      });
      expect(await db.event_eventos_sanitario.get(EVENT_ID)).toMatchObject({
        deleted_at: null,
      });
      expect(await db.event_eventos_animais.get(RELATION_ID)).toMatchObject({
        animal_id: ANIMAL_ID,
      });
      expect(await db.state_insumo_movimentacoes.get(EVENT_ID)).toMatchObject({
        deleted_at: null,
        quantidade_base: 2,
      });
      expect(
        await db.sync_pull_cursors.get(`eventos:fazenda:${FARM_ID}`),
      ).toBeUndefined();
      expect(
        await db.sync_pull_cursors.get(`eventos_sanitario:fazenda:${FARM_ID}`),
      ).toBeUndefined();
      expect(
        await db.sync_pull_cursors.get(
          `insumo_movimentacoes:fazenda:${FARM_ID}`,
        ),
      ).toBeUndefined();
    },
  );

  it("aplica tombstone remoto conservador quando não há operação pendente", async () => {
    await db.event_eventos.put({
      id: EVENT_ID,
      fazenda_id: FARM_ID,
      dominio: "sanitario",
      deleted_at: null,
      updated_at: CREATED_AT,
    } as never);
    mockFrom(
      (table: string) =>
        ({
          select: () => ({
            eq: async () => ({
              data:
                table === "eventos"
                  ? [
                      {
                        id: EVENT_ID,
                        fazenda_id: FARM_ID,
                        dominio: "sanitario",
                        deleted_at: "2026-07-31T12:00:00.000Z",
                        updated_at: "2026-07-31T12:00:00.000Z",
                      },
                    ]
                  : [],
              error: null,
            }),
          }),
        }) as never,
    );

    await pullSanitarioV2CutoverState(FARM_ID);

    expect(await db.event_eventos.get(EVENT_ID)).toMatchObject({
      deleted_at: "2026-07-31T12:00:00.000Z",
    });
  });
});
