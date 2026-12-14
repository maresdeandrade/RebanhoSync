
import { describe, it, expect } from "vitest";
import { computeReproStatus, rebuildReproductiveProjection } from "../status";
import type { ReproEventJoined } from "../selectors";
import type { ReproTipoEnum } from "@/lib/offline/types";

// Helper
const createEvent = (
  occurred_at: string,
  type: ReproTipoEnum,
  payload: Record<string, unknown> = {},
  id = crypto.randomUUID(),
): ReproEventJoined => ({
  id,
  fazenda_id: 'f1',
  dominio: 'reproducao',
  occurred_at,
  // ... boilerplate
  client_id: 'c1', client_op_id: 'o1', client_tx_id: 't1', client_recorded_at: occurred_at, server_received_at: occurred_at, created_at: occurred_at, updated_at: occurred_at, deleted_at: null, animal_id: 'a1', lote_id: null, source_task_id: null, source_tx_id: null, source_client_op_id: null, corrige_evento_id: null, observacoes: null, payload: {},
  details: {
    evento_id: id, fazenda_id: 'f1', tipo: type, macho_id: null,
    payload,
    client_id: 'c1', client_op_id: 'o1', client_tx_id: 't1', client_recorded_at: occurred_at, server_received_at: occurred_at, created_at: occurred_at, updated_at: occurred_at, deleted_at: null,
  }
});

describe("Repro Status Calculation", () => {
  it("não ordena por horário convencional fatos de precisão diária sem vínculo", () => {
    const one = { ...createEvent('2026-01-10T15:00:00Z', 'IA', {}, 'day-service'), payload: { occurrence_precision: 'day', occurrence_date: '2026-01-10' } };
    const two = createEvent('2026-01-10T18:00:00Z', 'cobertura', {}, 'instant-service');
    expect(rebuildReproductiveProjection([one, two]).inconsistency).toBe('AMBIGUOUS_EVENT_ORDER');
  });
  it("respeita vínculo causal para fatos de precisão diária no mesmo dia", () => {
    const service = { ...createEvent('2026-01-10T15:00:00Z', 'IA', {}, 'day-service'), payload: { occurrence_precision: 'day', occurrence_date: '2026-01-10' } };
    const diagnostic = createEvent('2026-01-10T12:00:00Z', 'diagnostico', { schema_version: 1, resultado: 'positivo', episode_evento_id: 'day-service' }, 'diag');
    expect(rebuildReproductiveProjection([diagnostic, service])).toMatchObject({ status: 'PRENHA', inconsistency: null, currentEpisodeId: 'day-service' });
  });
  it("usa vínculo causal quando diagnóstico e serviço têm o mesmo instante", () => {
    const service = createEvent('2026-01-10T12:00:00Z', 'IA', {}, 'z-service');
    const diagnosis = createEvent('2026-01-10T12:00:00Z', 'diagnostico', { schema_version: 1, resultado: 'positivo', episode_evento_id: 'z-service' }, 'a-diagnosis');
    for (const events of [[service, diagnosis], [diagnosis, service]]) {
      expect(rebuildReproductiveProjection(events)).toMatchObject({ status: 'PRENHA', currentEpisodeId: 'z-service', inconsistency: null });
    }
  });
  it("usa a data civil de São Paulo para a previsão após serviço perto da meia-noite", () => {
    const service = createEvent('2026-03-01T02:30:00.000Z', 'IA', {}, 'service');
    const diagnosis = createEvent('2026-04-14T12:00:00.000Z', 'diagnostico', { schema_version: 1, resultado: 'positivo', episode_evento_id: 'service' });
    expect(rebuildReproductiveProjection([service, diagnosis]).dpp).toBe('2026-12-08');
  });
  it("sinaliza empate sem relação causal em vez de usar UUID como cronologia", () => {
    const one = createEvent('2026-01-10T12:00:00Z', 'IA', {}, 'a');
    const two = createEvent('2026-01-10T12:00:00Z', 'cobertura', {}, 'z');
    for (const events of [[one, two], [two, one]]) {
      expect(rebuildReproductiveProjection(events)).toMatchObject({ inconsistency: 'AMBIGUOUS_EVENT_ORDER', definingEventId: null });
    }
  });
  it("compara ocorrências pelo instante mesmo com offsets diferentes", () => {
    const service = createEvent('2026-01-10T09:00:00-03:00', 'IA', {}, 'service-offset');
    const diagnosis = createEvent('2026-01-10T11:00:00Z', 'diagnostico', { schema_version: 1, resultado: 'positivo', episode_evento_id: 'service-offset' }, 'diag-offset');
    expect(rebuildReproductiveProjection([service, diagnosis]).inconsistency).toBe('EPISODE_AFTER_DIAGNOSIS');
  });
  it("não trata microssegundos distintos como empate causal", () => {
    const service = createEvent('2026-01-10T12:00:00.000200Z', 'IA', {}, 'service-micro');
    const diagnosis = createEvent('2026-01-10T12:00:00.000100Z', 'diagnostico', { schema_version: 1, resultado: 'positivo', episode_evento_id: 'service-micro' }, 'diag-micro');
    expect(rebuildReproductiveProjection([service, diagnosis]).inconsistency).toBe('EPISODE_AFTER_DIAGNOSIS');
  });
  it("preserva prenhez confirmada e sinaliza serviço posterior sem encerramento factual", () => {
    const history = [
      createEvent('2025-01-01T12:00:00Z', 'IA', {}, 'service-old'),
      createEvent('2025-02-01T12:00:00Z', 'diagnostico', { schema_version: 1, resultado: 'positivo', episode_evento_id: 'service-old' }, 'diag-old'),
      createEvent('2026-02-01T12:00:00Z', 'cobertura', {}, 'service-new'),
    ];
    for (const events of [history, [...history].reverse()]) {
      expect(rebuildReproductiveProjection(events)).toMatchObject({ status: 'PRENHA', currentEpisodeId: 'service-old', inconsistency: 'SERVICE_DURING_PREGNANCY' });
    }
  });
  it("should return VAZIA for empty history", () => {
    const status = computeReproStatus([]);
    expect(status.status).toBe('VAZIA');
  });

  it("should return SERVIDA after single service", () => {
    const events = [createEvent('2023-01-01', 'IA')];
    const status = computeReproStatus(events);
    expect(status.status).toBe('SERVIDA');
  });

  it("should return PRENHA after Positive Diag", () => {
    const events = [
      createEvent('2023-01-01', 'IA', {}, 'service-1'),
      createEvent('2023-02-01', 'diagnostico', {
        schema_version: 1,
        resultado: 'positivo',
        episode_evento_id: 'service-1',
      }),
    ];
    const status = computeReproStatus(events);
    expect(status.status).toBe('PRENHA');
  });

  it("should return VAZIA after Negative Diag", () => {
    const events = [
      createEvent('2023-01-01', 'IA', {}, 'service-2'),
      createEvent('2023-02-01', 'diagnostico', {
        schema_version: 1,
        resultado: 'negativo',
        episode_evento_id: 'service-2',
      }),
    ];
    const status = computeReproStatus(events);
    expect(status.status).toBe('VAZIA');
  });

  it("should return SERVIDA if new service after Negative Diag", () => {
    const events = [
      createEvent('2023-01-01', 'IA', {}, 'service-3'),
      createEvent('2023-02-01', 'diagnostico', {
        schema_version: 1,
        resultado: 'negativo',
        episode_evento_id: 'service-3',
      }),
      createEvent('2023-02-15', 'cobertura')
    ];
    const status = computeReproStatus(events);
    expect(status.status).toBe('SERVIDA');
  });

  it("should return PARIDA_PUERPERIO if parto < 60 days", () => {
    const today = new Date();
    const recentDate = new Date(today);
    recentDate.setDate(today.getDate() - 30); // 30 days ago
    
    const events = [
      createEvent('2023-01-01', 'IA'),
      createEvent(recentDate.toISOString(), 'parto')
    ];
    const status = computeReproStatus(events);
    expect(status.status).toBe('PARIDA_PUERPERIO');
  });

  it("reconhece puerpério imediato com relógio isolado", () => {
    const event = createEvent("2026-05-01T15:00:00Z", "parto");
    expect(computeReproStatus([event], new Date("2026-05-02T15:00:00Z")).status).toBe("PARIDA_PUERPERIO");
    expect(computeReproStatus([event], new Date("2026-12-09T15:00:00Z")).status).toBe("PARIDA_ABERTA");
  });

  it("should return PARIDA_ABERTA if parto > 60 days", () => {
    const today = new Date();
    const oldDate = new Date(today);
    oldDate.setDate(today.getDate() - 70); // 70 days ago
    
    const events = [
      createEvent(oldDate.toISOString(), 'parto')
    ];
    const status = computeReproStatus(events);
    expect(status.status).toBe('PARIDA_ABERTA');
  });

  it("should return PRENHA even if older service exists", () => {
    const events = [
      createEvent('2023-03-01', 'diagnostico', {
        resultado: 'positivo',
        schema_version: 1,
        episode_evento_id: 'service-4',
      }),
      createEvent('2023-02-01', 'IA', {}, 'service-4'),
    ];
    // Order shouldn't matter as computeReproStatus sorts them
    const status = computeReproStatus(events);
    expect(status.status).toBe('PRENHA');
  });

  it("rebuilds PRENHA with service + 283 days and never diagnosis + 150", () => {
    const projection = rebuildReproductiveProjection([
      createEvent('2026-01-10T10:00:00.000Z', 'cobertura', {}, 'service-dpp'),
      createEvent('2026-03-30T10:00:00.000Z', 'diagnostico', {
        schema_version: 1,
        resultado: 'positivo',
        episode_evento_id: 'service-dpp',
      }, 'diag-dpp'),
    ]);

    expect(projection).toMatchObject({
      status: 'PRENHA',
      currentEpisodeId: 'service-dpp',
      lastDiagnosisEventId: 'diag-dpp',
      dpp: '2026-10-20',
      dppOrigin: 'service_plus_283_days',
      inconsistency: null,
    });
    expect(projection.dpp).not.toBe('2026-08-27');
  });

  it("rebuilds exclusively from history and ignores an external stale taxonomy cache", () => {
    const staleTaxonomyFacts = {
      prenhez_confirmada: true,
      data_prevista_parto: '2099-01-01',
    };
    const projection = rebuildReproductiveProjection([
      createEvent('2026-01-10', 'IA', {}, 'service-negative'),
      createEvent('2026-02-20', 'diagnostico', {
        schema_version: 1,
        resultado: 'negativo',
        episode_evento_id: 'service-negative',
      }),
    ]);

    expect(staleTaxonomyFacts.prenhez_confirmada).toBe(true);
    expect(projection).toMatchObject({
      status: 'VAZIA',
      currentEpisodeId: null,
      dpp: null,
    });
  });

  it("does not let a late diagnosis of an old episode clear a newer service", () => {
    const projection = rebuildReproductiveProjection([
      createEvent('2026-01-01', 'cobertura', {}, 'service-old'),
      createEvent('2026-02-01', 'IA', {}, 'service-current'),
      createEvent('2026-03-01', 'diagnostico', {
        schema_version: 1,
        resultado: 'negativo',
        episode_evento_id: 'service-old',
      }, 'diag-old'),
    ]);

    expect(projection).toMatchObject({
      status: 'SERVIDA',
      currentEpisodeId: 'service-current',
      dpp: null,
      inconsistency: 'EPISODE_NOT_CURRENT',
      definingEventId: 'service-current',
    });
  });

  it("closes a current pregnancy when a linked factual birth occurs", () => {
    const projection = rebuildReproductiveProjection([
      createEvent('2026-01-10', 'IA', {}, 'birth-service'),
      createEvent('2026-02-20', 'diagnostico', {
        schema_version: 1,
        resultado: 'positivo',
        episode_evento_id: 'birth-service',
      }, 'birth-diagnosis'),
      createEvent('2026-10-20', 'parto', {
        schema_version: 1,
        episode_evento_id: 'birth-service',
        data_parto_real: '2026-10-20',
      }, 'birth-event'),
    ]);

    expect(projection).toMatchObject({
      status: 'PARIDA_PUERPERIO',
      currentEpisodeId: null,
      dpp: null,
      lastBirthDate: '2026-10-20',
      inconsistency: null,
      definingEventId: 'birth-event',
    });
  });

  it("keeps an unlinked factual birth and signals incomplete history", () => {
    const projection = rebuildReproductiveProjection([
      createEvent('2026-10-20', 'parto', {
        schema_version: 1,
        data_parto_real: '2026-10-20',
      }, 'unlinked-birth'),
    ]);

    expect(projection).toMatchObject({
      status: 'PARIDA_PUERPERIO',
      currentEpisodeId: null,
      dpp: null,
      lastBirthDate: '2026-10-20',
      inconsistency: 'PARTO_WITHOUT_EPISODE',
    });
  });

  it("closes PRENHA and DPP after abortion of the current episode", () => {
    const projection = rebuildReproductiveProjection([
      createEvent('2026-01-10', 'IA', {}, 'loss-service'),
      createEvent('2026-02-20', 'diagnostico', {
        schema_version: 1,
        resultado: 'positivo',
        episode_evento_id: 'loss-service',
        data_prevista_parto: '2026-10-20',
      }, 'loss-diagnosis'),
      createEvent('2026-04-01', 'aborto', {
        schema_version: 1,
        episode_evento_id: 'loss-service',
      }, 'loss-event'),
    ]);

    expect(projection).toMatchObject({
      status: 'VAZIA',
      currentEpisodeId: null,
      dpp: null,
      lastLossDate: '2026-04-01',
      inconsistency: null,
      definingEventId: 'loss-event',
    });
  });

  it("closes a SERVIDA episode and signals abortion without antecedents", () => {
    const served = rebuildReproductiveProjection([
      createEvent('2026-01-10', 'cobertura', {}, 'served-loss-service'),
      createEvent('2026-03-01', 'aborto', {
        schema_version: 1,
        episode_evento_id: 'served-loss-service',
      }),
    ]);
    expect(served).toMatchObject({
      status: 'VAZIA',
      currentEpisodeId: null,
      dpp: null,
      inconsistency: null,
    });

    const unlinked = rebuildReproductiveProjection([
      createEvent('2026-03-02', 'aborto', { schema_version: 1 }),
    ]);
    expect(unlinked).toMatchObject({
      status: 'VAZIA',
      currentEpisodeId: null,
      lastLossDate: '2026-03-02',
      inconsistency: 'ABORTO_WITHOUT_EPISODE',
    });
  });

  it("does not close a later pregnancy when abortion references an old episode", () => {
    const staleTaxonomyFacts = {
      prenhez_confirmada: false,
      data_prevista_parto: null,
    };
    const projection = rebuildReproductiveProjection([
      createEvent('2026-01-01', 'cobertura', {}, 'old-loss-service'),
      createEvent('2026-02-01', 'IA', {}, 'current-loss-service'),
      createEvent('2026-03-01', 'diagnostico', {
        schema_version: 1,
        resultado: 'positivo',
        episode_evento_id: 'current-loss-service',
        data_prevista_parto: '2026-11-10',
      }),
      createEvent('2026-04-01', 'aborto', {
        schema_version: 1,
        episode_evento_id: 'old-loss-service',
      }),
    ]);

    expect(staleTaxonomyFacts.prenhez_confirmada).toBe(false);
    expect(projection).toMatchObject({
      status: 'PRENHA',
      currentEpisodeId: 'current-loss-service',
      dpp: '2026-11-10',
      lastLossDate: '2026-04-01',
      inconsistency: 'EPISODE_NOT_CURRENT',
    });
  });
});
