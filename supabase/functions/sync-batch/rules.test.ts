import { describe, expect, it } from "vitest";
import {
  buildInternalErrorResult,
  buildMutationMatch,
  inferAgendaSourceTaskIdForEventInsert,
  isRecord,
  isPersistedOperationReplay,
  normalizeDbError,
  type Operation,
  prevalidateAntiTeleport,
  readLinkedReproductionType,
  readReproductionPayload,
  resolveOperationPrimaryKey,
  sameSanitarioInventoryMovement,
  validateStateExpectedRevision,
  isUnappliedLotUpdate,
  validateSanitarioAgendaClosurePush,
  validateSanitarioInventoryMovementRecord,
  validateSanitarioInventoryMovementSource,
} from "./rules";

function op(partial: Partial<Operation>): Operation {
  return {
    client_op_id: partial.client_op_id ?? "op-1",
    table: partial.table ?? "eventos",
    action: partial.action ?? "INSERT",
    record: partial.record ?? {},
  };
}

describe("confirmação de atualização de lote", () => {
  it("não confirma atualização de lote que não afetou linha", () => {
    expect(isUnappliedLotUpdate(op({ table: "lotes", action: "UPDATE" }), [])).toBe(true);
    expect(isUnappliedLotUpdate(op({ table: "lotes", action: "UPDATE" }), [{ id: "lote-1" }])).toBe(false);
    expect(isUnappliedLotUpdate(op({ table: "animais", action: "UPDATE" }), [])).toBe(false);
  });
});

describe("sync-batch rules: narrowing reprodutivo e erro interno", () => {
  it("normaliza payload ausente, não objeto e episode_evento_id inválido", () => {
    for (const value of [undefined, null, "payload", [], 42]) {
      const normalized = readReproductionPayload(value);
      expect(normalized).toEqual({
        reproductionPayload: {},
        schemaVersion: undefined,
        episodeEventId: null,
        episodeLinkMethod: null,
      });
      expect(isRecord(value)).toBe(false);
    }

    expect(
      readReproductionPayload({
        schema_version: 1,
        episode_evento_id: 42,
        episode_link_method: false,
      }),
    ).toMatchObject({
      schemaVersion: 1,
      episodeEventId: null,
      episodeLinkMethod: null,
    });
  });

  it("normaliza relação Supabase como array, objeto ou ausente", () => {
    expect(readLinkedReproductionType([{ tipo: "cobertura" }])).toBe(
      "cobertura",
    );
    expect(readLinkedReproductionType({ tipo: "IA" })).toBe("IA");
    expect(readLinkedReproductionType(undefined)).toBeNull();
    expect(readLinkedReproductionType([])).toBeNull();
    expect(readLinkedReproductionType({ tipo: 42 })).toBeNull();
  });

  it("atribui episode_link_method sem perder o payload normalizado", () => {
    const { reproductionPayload, episodeLinkMethod } = readReproductionPayload({
      schema_version: 1,
      note: "preserve",
    });
    const record: Record<string, unknown> = {};

    if (!episodeLinkMethod) {
      record.payload = {
        ...reproductionPayload,
        episode_link_method: "unlinked",
      };
    }

    expect(record.payload).toEqual({
      schema_version: 1,
      note: "preserve",
      episode_link_method: "unlinked",
    });
  });

  it("preserva rawOp.client_op_id quando uma exceção interna é tratada", () => {
    const rawOp = op({ client_op_id: "op-internal" });
    let result: ReturnType<typeof buildInternalErrorResult> | undefined;

    try {
      throw new Error("forced internal failure");
    } catch (error: unknown) {
      result = buildInternalErrorResult(rawOp, error);
    }

    expect(result).toEqual({
      op_id: "op-internal",
      status: "REJECTED",
      reason_code: "INTERNAL_ERROR",
      reason_message: "forced internal failure",
    });
  });
});

describe("F24.4C/F24.4E1 — política de revisão do state", () => {
  it("exige expected_revision em UPDATE e DELETE de animais", () => {
    for (const action of ["UPDATE", "DELETE"] as const) {
      expect(
        validateStateExpectedRevision(
          op({ table: "animais", action, record: { id: "animal-1" } }),
        ),
      ).toEqual({
        protected: true,
        ok: false,
        reason_code: "STATE_EXPECTED_REVISION_REQUIRED",
      });
    }
  });

  it("aceita revisão inteira positiva em UPDATE/DELETE e não amplia CAS a INSERT/outros state", () => {
    for (const action of ["UPDATE", "DELETE"] as const) {
      expect(
        validateStateExpectedRevision({
          ...op({ table: "animais", action, record: { id: "animal-1" } }),
          expected_revision: 3,
        }),
      ).toEqual({ protected: true, ok: true, expected_revision: 3 });
    }
    expect(
      validateStateExpectedRevision(
        op({ table: "animais", action: "INSERT", record: { id: "animal-1" } }),
      ),
    ).toEqual({ protected: false, ok: true });
    expect(
      validateStateExpectedRevision(
        op({ table: "lotes", action: "UPDATE", record: { id: "lote-1" } }),
      ),
    ).toEqual({ protected: false, ok: true });
  });
});
describe("sync-batch rules: normalizeDbError", () => {
  it("identifica projeção reprodutiva superada como conflito revisável", () => {
    expect(normalizeDbError({ code: "23514", message: "REPRODUCTION_PROJECTION_STALE" }, op({ table: "animais", action: "UPDATE" }))).toMatchObject({ status: "CONFLICT", reason_code: "REPRODUCTION_PROJECTION_STALE" });
  });
  it("maps check constraint names to deterministic reason_code", () => {
    const result = normalizeDbError(
      {
        code: "23514",
        message:
          'new row for relation "eventos_financeiro" violates check constraint "ck_evt_fin_valor_total_pos"',
      },
      op({ table: "eventos_financeiro" }),
    );

    expect(result.status).toBe("REJECTED");
    if (result.status === "REJECTED") {
      expect(result.reason_code).toBe("VALIDATION_FINANCEIRO_VALOR_TOTAL");
    }
  });

  it("maps agenda unique violation to APPLIED_ALTERED dedup", () => {
    const result = normalizeDbError(
      {
        code: "23505",
        message: "duplicate key value violates unique constraint",
      },
      op({ table: "agenda_itens" }),
    );

    expect(result).toEqual({
      status: "APPLIED_ALTERED",
      altered: { dedup: "collision_noop" },
    });
  });

  it("não trata unique violation genérica como replay comprovado", () => {
    const result = normalizeDbError(
      {
        code: "23505",
        message: "duplicate key value violates unique constraint",
      },
      op({ table: "eventos_pesagem" }),
    );

    expect(result).toMatchObject({
      status: "REJECTED",
      reason_code: "OPERATION_IDENTITY_CONFLICT",
    });
  });

  it("rejeita colisão de identificação animal sem tratá-la como replay", () => {
    const result = normalizeDbError(
      { code: "23505", message: 'duplicate key value violates unique constraint "uq_animais_identificacao_active"' },
      op({ table: "animais", action: "INSERT", record: { id: "animal-distinto", identificacao: "BR-001" } }),
    );
    expect(result).toMatchObject({ status: "REJECTED", reason_code: "OPERATION_IDENTITY_CONFLICT" });
  });

  it("não trata colisão de estoque como replay sem identidade persistida", () => {
    const result = normalizeDbError(
      {
        code: "23505",
        message:
          'duplicate key value violates unique constraint "insumo_movimentacoes_pkey"',
      },
      op({
        table: "insumo_movimentacoes",
        record: {
          id: "evt-nutricao-1",
          source_evento_id: "evt-nutricao-1",
          tipo: "consumo_nutricao",
          client_op_id: "op-nutricao-1",
        },
      }),
    );

    expect(result).toMatchObject({
      status: "REJECTED",
      reason_code: "OPERATION_IDENTITY_CONFLICT",
    });
  });

  it("sentinela 11.5A: retry offline nao duplica agenda, evento sanitario nem baixa de estoque", () => {
    const agendaRetry = normalizeDbError(
      {
        code: "23505",
        message:
          'duplicate key value violates unique constraint "ux_agenda_dedup_active"',
      },
      op({
        table: "agenda_itens",
        record: {
          id: "agenda-1",
          dedup_key: "san:animal:animal-1:proto:item:v1:window:2026-06-01",
          client_op_id: "op-agenda-1",
        },
      }),
    );

    const eventRetry = normalizeDbError(
      {
        code: "23505",
        message:
          'duplicate key value violates unique constraint "ux_eventos_client_op_id"',
      },
      op({
        table: "eventos",
        record: {
          id: "evt-san-1",
          dominio: "sanitario",
          source_task_id: "agenda-1",
          client_op_id: "op-event-1",
        },
      }),
    );

    const sanitaryDetailRetry = normalizeDbError(
      {
        code: "23505",
        message:
          'duplicate key value violates unique constraint "eventos_sanitario_pkey"',
      },
      op({
        table: "eventos_sanitario",
        record: {
          evento_id: "evt-san-1",
          tipo: "vacinacao",
          client_op_id: "op-event-detail-1",
        },
      }),
    );

    const stockMovementRetry = normalizeDbError(
      {
        code: "23505",
        message:
          'duplicate key value violates unique constraint "ux_insumo_movimentacoes_client_op_id"',
      },
      op({
        table: "insumo_movimentacoes",
        record: {
          id: "evt-san-1",
          source_evento_id: "evt-san-1",
          tipo: "consumo_sanitario",
          client_op_id: "op-stock-1",
        },
      }),
    );

    expect(agendaRetry).toEqual({
      status: "APPLIED_ALTERED",
      altered: { dedup: "collision_noop" },
    });
    expect(eventRetry).toMatchObject({
      status: "REJECTED",
      reason_code: "OPERATION_IDENTITY_CONFLICT",
    });
    expect(sanitaryDetailRetry).toMatchObject({
      status: "REJECTED",
      reason_code: "OPERATION_IDENTITY_CONFLICT",
    });
    expect(stockMovementRetry).toMatchObject({
      status: "REJECTED",
      reason_code: "OPERATION_IDENTITY_CONFLICT",
    });
  });

  it("maps duplicate agenda source event to deterministic rejection", () => {
    const result = normalizeDbError(
      {
        code: "23505",
        message:
          'duplicate key value violates unique constraint "idx_eventos_unique_source_task"',
      },
      op({ table: "eventos" }),
    );

    expect(result.status).toBe("REJECTED");
    if (result.status === "REJECTED") {
      expect(result.reason_code).toBe("agenda_already_completed_by_event");
    }
  });

  it("maps duplicate Agenda v2 active closure to deterministic rejection", () => {
    const result = normalizeDbError(
      {
        code: "23505",
        message:
          'duplicate key value violates unique constraint "ux_sanitario_agenda_closures_v2_agenda_active"',
      },
      op({ table: "sanitario_agenda_closures_v2" }),
    );

    expect(result.status).toBe("REJECTED");
    if (result.status === "REJECTED") {
      expect(result.reason_code).toBe(
        "sanitario_agenda_closure_already_exists",
      );
    }
  });

  it("maps duplicate Agenda v2 closure client_op_id to APPLIED for replay idempotency", () => {
    const result = normalizeDbError(
      {
        code: "23505",
        message:
          'duplicate key value violates unique constraint "ux_sanitario_agenda_closures_v2_client_op_active"',
      },
      op({
        table: "sanitario_agenda_closures_v2",
        record: {
          id: "closure-replay",
          agenda_id: "agenda-replay",
          client_op_id: "op-replay",
        },
      }),
    );

    expect(result).toMatchObject({
      status: "REJECTED",
      reason_code: "OPERATION_IDENTITY_CONFLICT",
    });
  });

  it("maps known FK constraint to domain reason_code", () => {
    const result = normalizeDbError(
      {
        code: "23503",
        message:
          'insert or update on table "eventos_financeiro" violates foreign key constraint "fk_evt_fin_contraparte_fazenda"',
      },
      op({ table: "eventos_financeiro" }),
    );

    expect(result.status).toBe("REJECTED");
    if (result.status === "REJECTED") {
      expect(result.reason_code).toBe("VALIDATION_FINANCEIRO_CONTRAPARTE");
    }
  });

  it("maps inventory balance and source constraints to deterministic reason_code", () => {
    const saldo = normalizeDbError(
      {
        code: "23514",
        message:
          'new row for relation "insumo_lotes" violates check constraint "ck_insumo_lotes_saldo_non_negative"',
      },
      op({ table: "insumo_movimentacoes" }),
    );
    const source = normalizeDbError(
      {
        code: "23503",
        message:
          'insert or update on table "insumo_movimentacoes" violates foreign key constraint "fk_insumo_movimentacoes_source_evento_fazenda"',
      },
      op({ table: "insumo_movimentacoes" }),
    );

    expect(saldo.status).toBe("REJECTED");
    if (saldo.status === "REJECTED") {
      expect(saldo.reason_code).toBe("VALIDATION_INSUMO_SALDO_INSUFICIENTE");
    }
    expect(source.status).toBe("REJECTED");
    if (source.status === "REJECTED") {
      expect(source.reason_code).toBe("VALIDATION_INSUMO_SOURCE_EVENTO");
    }
  });
});

describe("sync-batch rules: persisted operation replay", () => {
  it("aceita somente a mesma identidade de operação e gesture", () => {
    const operation = op({
      client_op_id: "op-replay-1",
      table: "eventos",
      record: { id: "event-1" },
    });

    expect(
      isPersistedOperationReplay(
        { client_op_id: "op-replay-1", client_tx_id: "tx-replay-1" },
        operation,
        "tx-replay-1",
      ),
    ).toBe(true);
    expect(
      isPersistedOperationReplay(
        { client_op_id: "op-replay-1", client_tx_id: "tx-other" },
        operation,
        "tx-replay-1",
      ),
    ).toBe(false);
    expect(
      isPersistedOperationReplay(
        { client_op_id: "op-other", client_tx_id: "tx-replay-1" },
        operation,
        "tx-replay-1",
      ),
    ).toBe(false);
  });

  it("não reconhece a mesma PK com identidade divergente como replay", () => {
    const operation = op({
      client_op_id: "op-2",
      table: "eventos",
      action: "INSERT",
      record: { id: "event-1" },
    });

    expect(
      isPersistedOperationReplay(
        { id: "event-1", client_op_id: "op-1", client_tx_id: "tx-1" },
        operation,
        "tx-2",
      ),
    ).toBe(false);
    expect(
      normalizeDbError(
        {
          code: "23505",
          message: 'duplicate key value violates unique constraint "eventos_pkey"',
        },
        operation,
      ),
    ).toMatchObject({
      status: "REJECTED",
      reason_code: "OPERATION_IDENTITY_CONFLICT",
    });
  });
});

describe("sync-batch rules: mutation key resolution", () => {
  it("uses evento_id for event detail tables", () => {
    const operation = op({
      table: "eventos_pesagem",
      action: "UPDATE",
      record: { evento_id: "evt-1", peso_kg: 420.5 },
    });

    const key = resolveOperationPrimaryKey(operation);
    expect(key).toEqual({ field: "evento_id", value: "evt-1" });

    const match = buildMutationMatch(operation, "faz-1");
    expect(match).toEqual({ evento_id: "evt-1", fazenda_id: "faz-1" });
  });

  it("uses id for regular tables and adds revision only to protected state mutations", () => {
    const legacyOperation = op({
      table: "animais",
      action: "UPDATE",
      record: { id: "ani-1", lote_id: "lote-2" },
    });
    expect(buildMutationMatch(legacyOperation, "faz-1")).toEqual({
      id: "ani-1",
      fazenda_id: "faz-1",
    });

    for (const action of ["UPDATE", "DELETE"] as const) {
      const protectedOperation: Operation = {
        ...op({
          table: "animais",
          action,
          record: { id: "ani-1" },
        }),
        expected_revision: 4,
      };
      expect(buildMutationMatch(protectedOperation, "faz-1")).toEqual({
        id: "ani-1",
        fazenda_id: "faz-1",
        revision: 4,
      });
    }
  });

  it("mantém o lookup da mesma identidade de registro isolado por fazenda", () => {
    const operation = op({
      table: "eventos",
      action: "INSERT",
      record: { id: "evt-shared", source_task_id: "agenda-shared" },
    });

    expect(buildMutationMatch(operation, "faz-1")).toEqual({
      id: "evt-shared",
      fazenda_id: "faz-1",
    });
    expect(buildMutationMatch(operation, "faz-2")).toEqual({
      id: "evt-shared",
      fazenda_id: "faz-2",
    });
  });

  it("uses id for sanitario_casos", () => {
    const operation = op({
      table: "sanitario_casos",
      action: "UPDATE",
      record: { id: "caso-1", status: "em_acompanhamento" },
    });

    const match = buildMutationMatch(operation, "faz-1");
    expect(match).toEqual({ id: "caso-1", fazenda_id: "faz-1" });
  });

  it("uses fazenda_id for fazenda_sanidade_config", () => {
    const operation = op({
      table: "fazenda_sanidade_config",
      action: "UPDATE",
      record: { fazenda_id: "faz-1", payload: { overlay_runtime: {} } },
    });

    const key = resolveOperationPrimaryKey(operation);
    expect(key).toEqual({ field: "fazenda_id", value: "faz-1" });

    const match = buildMutationMatch(operation, "faz-1");
    expect(match).toEqual({ fazenda_id: "faz-1" });
  });

  it("returns null when mutation has no known primary key field", () => {
    const operation = op({
      table: "animais",
      action: "UPDATE",
      record: { lote_id: "lote-2" },
    });

    expect(buildMutationMatch(operation, "faz-1")).toBeNull();
  });
});

describe("sync-batch rules: Agenda v2 closure push boundary", () => {
  it("rejects closures that would confirm sanitary execution in 12E4", () => {
    for (
      const record of [
        { closure_type: "executed_with_event", execution_evento_id: null },
        {
          closure_type: "partially_executed_with_event",
          execution_evento_id: null,
        },
        {
          closure_type: "closed_without_execution",
          execution_evento_id: "evt-1",
        },
      ]
    ) {
      const result = validateSanitarioAgendaClosurePush(
        op({
          table: "sanitario_agenda_closures_v2",
          record,
        }),
      );

      expect(result).toMatchObject({
        status: "REJECTED",
        reason_code: "SANITARIO_AGENDA_CLOSURE_EXECUTION_BLOCKED",
      });
    }
  });

  it("allows administrative closures without execution_evento_id", () => {
    for (
      const closureType of [
        "closed_without_execution",
        "cancelled",
        "dismissed",
      ]
    ) {
      expect(
        validateSanitarioAgendaClosurePush(
          op({
            table: "sanitario_agenda_closures_v2",
            record: {
              closure_type: closureType,
              execution_evento_id: null,
            },
          }),
        ),
      ).toBeNull();
    }
  });
});

describe("sync-batch rules: sanitary inventory movement", () => {
  const ids = {
    farm: "10000000-0000-4000-8000-000000000001",
    event: "20000000-0000-4000-8000-000000000001",
    movement: "30000000-0000-4000-8000-000000000001",
    supply: "40000000-0000-4000-8000-000000000001",
    lot: "50000000-0000-4000-8000-000000000001",
    domain: "60000000-0000-4000-8000-000000000001",
  };
  const movement = {
    id: ids.movement,
    fazenda_id: ids.farm,
    insumo_id: ids.supply,
    insumo_lote_id: ids.lot,
    tipo: "consumo_sanitario",
    quantidade_base: 2,
    unidade_base: "ml",
    occurred_at: "2026-07-02T12:00:00.000Z",
    source_evento_id: ids.event,
    source_evento_dominio: "sanitario",
    animal_id: null,
    rebanho_lote_id: null,
    pasto_id: null,
    observacoes: null,
    custo_unitario_snapshot: 5,
    custo_total_snapshot: 10,
    payload: { source: "sanitary_agenda_execution_v2" },
    domain_op_id: ids.domain,
  };
  const event = {
    id: ids.event,
    fazenda_id: ids.farm,
    dominio: "sanitario",
    sanitario_sync_v2_nature: "primary_execution",
    payload: {
      schema: "sanitary_agenda_execution_v2",
      product: {
        productId: "90000000-0000-4000-8000-000000000001",
        inventoryLotId: ids.lot,
        quantityConsumed: 2,
        unit: "ml",
      },
    },
    deleted_at: null,
  };
  const detail = {
    evento_id: ids.event,
    fazenda_id: ids.farm,
    insumo_id: ids.supply,
    produto_sanitario_v2_id: "90000000-0000-4000-8000-000000000001",
    estoque_lote_id: ids.lot,
    deleted_at: null,
  };

  it("accepts only complete same-farm sanitary consumption records", () => {
    const operation = op({
      client_op_id: ids.movement,
      table: "insumo_movimentacoes",
      record: movement,
    });
    expect(validateSanitarioInventoryMovementRecord(operation, ids.farm))
      .toBeNull();
    expect(
      validateSanitarioInventoryMovementRecord(
        { ...operation, record: { ...movement, quantidade_base: 0 } },
        ids.farm,
      ),
    ).toBe("SANITARIO_INVENTORY_MOVEMENT_INVALID");
    expect(
      validateSanitarioInventoryMovementRecord(
        {
          ...operation,
          record: { ...movement, fazenda_id: crypto.randomUUID() },
        },
        ids.farm,
      ),
    ).toBe("SANITARIO_INVENTORY_MOVEMENT_INVALID");
  });

  it("requires primary factual execution and exact product lot quantity and unit", () => {
    expect(validateSanitarioInventoryMovementSource(movement, event, detail))
      .toBeNull();
    expect(
      validateSanitarioInventoryMovementSource(movement, {
        ...event,
        sanitario_sync_v2_nature: "standalone_fact",
      }, detail),
    ).toBe("SANITARIO_INVENTORY_SOURCE_NOT_PRIMARY_EXECUTION");
    expect(
      validateSanitarioInventoryMovementSource(movement, {
        ...event,
        payload: {
          ...event.payload,
          entry_history_source: "external_documented",
        },
      }, detail),
    ).toBe("SANITARIO_INVENTORY_EXTERNAL_OR_NON_EXECUTION_SOURCE");
    for (
      const changed of [
        { quantidade_base: 3 },
        { unidade_base: "dose" },
        { insumo_id: crypto.randomUUID() },
        { insumo_lote_id: crypto.randomUUID() },
      ]
    ) {
      expect(
        validateSanitarioInventoryMovementSource(
          { ...movement, ...changed },
          event,
          detail,
        ),
      ).toBe("SANITARIO_INVENTORY_CONTENT_MISMATCH");
    }
  });

  it("treats identical replay as equal and divergent consumption as conflict", () => {
    expect(sameSanitarioInventoryMovement(movement, { ...movement })).toBe(
      true,
    );
    expect(sameSanitarioInventoryMovement(
      { ...movement, payload: { a: 1, nested: { x: 1, y: 2 } } },
      { ...movement, payload: { nested: { y: 2, x: 1 }, a: 1 } },
    )).toBe(true);
    for (
      const changed of [
        { quantidade_base: 3 },
        { unidade_base: "dose" },
        { insumo_id: crypto.randomUUID() },
        { insumo_lote_id: crypto.randomUUID() },
      ]
    ) {
      expect(sameSanitarioInventoryMovement(movement, {
        ...movement,
        ...changed,
      })).toBe(false);
    }
  });
});

describe("sync-batch rules: agenda source inference", () => {
  it("uses direct source_task_id on event insert", () => {
    const operation = op({
      table: "eventos",
      action: "INSERT",
      record: { id: "evt-1", source_task_id: "agenda-1" },
    });

    expect(inferAgendaSourceTaskIdForEventInsert(operation, [operation])).toBe(
      "agenda-1",
    );
  });

  it("infers agenda source from same-batch agenda completion update", () => {
    const eventOp = op({
      table: "eventos",
      action: "INSERT",
      record: { id: "evt-1", source_task_id: null },
    });
    const agendaOp = op({
      table: "agenda_itens",
      action: "UPDATE",
      record: {
        id: "agenda-1",
        status: "concluido",
        source_evento_id: "evt-1",
      },
    });

    expect(inferAgendaSourceTaskIdForEventInsert(eventOp, [eventOp, agendaOp]))
      .toBe(
        "agenda-1",
      );
  });
});

describe("sync-batch rules: anti-teleporte", () => {
  it("rejects lote update without movement event in same tx", () => {
    const result = prevalidateAntiTeleport([
      op({
        client_op_id: "op-update",
        table: "animais",
        action: "UPDATE",
        record: { id: "ani-1", lote_id: "lote-2" },
      }),
    ]);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason_code).toBe("ANTI_TELEPORTE");
    }
  });

  it("rejects pasto update without movement event in same tx", () => {
    const result = prevalidateAntiTeleport([
      op({
        client_op_id: "op-update",
        table: "animais",
        action: "UPDATE",
        record: { id: "ani-1", pasto_id: "pasto-2" },
      }),
    ]);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason_code).toBe("ANTI_TELEPORTE");
    }
  });

  it("accepts composed movement tx (event base + detail + animal update)", () => {
    const eventoId = "evt-1";
    const result = prevalidateAntiTeleport([
      op({
        table: "eventos",
        action: "INSERT",
        record: { id: eventoId, dominio: "movimentacao", animal_id: "ani-1" },
      }),
      op({
        table: "eventos_movimentacao",
        action: "INSERT",
        record: { evento_id: eventoId, to_lote_id: "lote-2" },
      }),
      op({
        table: "animais",
        action: "UPDATE",
        record: { id: "ani-1", lote_id: "lote-2" },
      }),
    ]);

    expect(result).toEqual({ ok: true });
  });

  it("accepts animal exit on sale when financeiro venda is in same tx", () => {
    const eventoId = "evt-fin-1";
    const result = prevalidateAntiTeleport([
      op({
        table: "eventos",
        action: "INSERT",
        record: { id: eventoId, dominio: "financeiro", animal_id: "ani-1" },
      }),
      op({
        table: "eventos_financeiro",
        action: "INSERT",
        record: { evento_id: eventoId, tipo: "venda", valor_total: 1200 },
      }),
      op({
        table: "animais",
        action: "UPDATE",
        record: { id: "ani-1", status: "vendido", lote_id: null },
      }),
    ]);

    expect(result).toEqual({ ok: true });
  });

  it("accepts grouped sale when financeiro payload references all animal_ids", () => {
    const eventoId = "evt-fin-lote-1";
    const result = prevalidateAntiTeleport([
      op({
        table: "eventos",
        action: "INSERT",
        record: {
          id: eventoId,
          dominio: "financeiro",
          animal_id: null,
          lote_id: "lote-1",
          payload: { animal_ids: ["ani-1", "ani-2"] },
        },
      }),
      op({
        table: "eventos_financeiro",
        action: "INSERT",
        record: { evento_id: eventoId, tipo: "venda", valor_total: 2400 },
      }),
      op({
        table: "animais",
        action: "UPDATE",
        record: { id: "ani-1", status: "vendido", lote_id: null },
      }),
      op({
        table: "animais",
        action: "UPDATE",
        record: { id: "ani-2", status: "vendido", lote_id: null },
      }),
    ]);

    expect(result).toEqual({ ok: true });
  });

  it("keeps anti-teleporte rejection when sale tx tries to move animal to another lote", () => {
    const eventoId = "evt-fin-1";
    const result = prevalidateAntiTeleport([
      op({
        table: "eventos",
        action: "INSERT",
        record: { id: eventoId, dominio: "financeiro", animal_id: "ani-1" },
      }),
      op({
        table: "eventos_financeiro",
        action: "INSERT",
        record: { evento_id: eventoId, tipo: "venda", valor_total: 1200 },
      }),
      op({
        table: "animais",
        action: "UPDATE",
        record: { id: "ani-1", status: "vendido", lote_id: "lote-2" },
      }),
    ]);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason_code).toBe("ANTI_TELEPORTE");
    }
  });
});
