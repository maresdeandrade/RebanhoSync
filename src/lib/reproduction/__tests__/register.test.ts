import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/supabase", () => ({ supabase: { auth: { getSession: vi.fn() } } }));
import { EventValidationError } from "@/lib/events/validators";
import { db } from "@/lib/offline/db";
import { createGesture } from "@/lib/offline/ops";
import { supabase } from "@/lib/supabase";
import { getBirthEventId } from "@/lib/reproduction/neonatal";
import {
  buildReproductionGesture,
  prepareReproductionGesture,
  registerReproductionGesture,
} from "../register";

async function seedAnimal(id: string, fazendaId = "farm-1") {
  const now = new Date().toISOString();
  await db.state_animais.add({
    id,
    fazenda_id: fazendaId,
    identificacao: id.toUpperCase(),
    sexo: "F",
    status: "ativo",
    lote_id: null,
    data_nascimento: "2024-01-01",
    data_entrada: null,
    data_saida: null,
    pai_id: null,
    mae_id: null,
    nome: null,
    rfid: null,
    especie: "bovino",
    origem: null,
    raca: null,
    papel_macho: null,
    habilitado_monta: false,
    observacoes: null,
    payload: {},
    client_id: "client-1",
    client_op_id: `op-${id}`,
    client_tx_id: `tx-${id}`,
    client_recorded_at: now,
    server_received_at: now,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  });
}

async function seedService({
  id,
  animalId,
  fazendaId = "farm-1",
  tipo = "cobertura",
  occurredAt = "2026-01-10T10:00:00.000Z",
}: {
  id: string;
  animalId: string;
  fazendaId?: string;
  tipo?: "cobertura" | "IA" | "diagnostico";
  occurredAt?: string;
}) {
  const now = "2026-03-20T10:00:00.000Z";
  await db.event_eventos.add({
    id,
    fazenda_id: fazendaId,
    dominio: "reproducao",
    occurred_at: occurredAt,
    animal_id: animalId,
    lote_id: null,
    source_task_id: null,
    source_tx_id: null,
    source_client_op_id: null,
    corrige_evento_id: null,
    observacoes: null,
    payload: {},
    client_id: "client-1",
    client_op_id: `op-${id}`,
    client_tx_id: `tx-${id}`,
    client_recorded_at: now,
    server_received_at: now,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  });
  await db.event_eventos_reproducao.add({
    evento_id: id,
    fazenda_id: fazendaId,
    tipo,
    macho_id: "touro-1",
    payload: { schema_version: 1 },
    client_id: "client-1",
    client_op_id: `op-${id}`,
    client_tx_id: `tx-${id}`,
    client_recorded_at: now,
    server_received_at: now,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  });
}

describe("buildReproductionGesture", () => {
  beforeEach(async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "http://localhost:54321");
    vi.spyOn(supabase.auth, "getSession").mockResolvedValue({
      data: { session: { user: { id: "user-a" } } } as never,
      error: null,
    });
    await db.local_ownership.put({
      key: "local-session",
      owner_user_id: "user-a",
      updated_at: new Date().toISOString(),
    });
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => undefined,
    });
    await db.state_animais.clear();
    await db.event_eventos.clear();
    await db.event_eventos_reproducao.clear();
    await db.queue_ops.clear();
    await db.queue_gestures.clear();
    await db.sync_sanitario_v2_cutovers.clear();
    await db.state_agenda_itens.clear();
    await db.ops_sanitario_agenda_animais_v2.clear();
    await db.ops_sanitario_agenda_v2.clear();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await db.local_ownership.clear();
    vi.unstubAllGlobals();
    await db.state_animais.clear();
    await db.event_eventos.clear();
    await db.event_eventos_reproducao.clear();
    await db.queue_ops.clear();
    await db.queue_gestures.clear();
    await db.sync_sanitario_v2_cutovers.clear();
    await db.state_agenda_itens.clear();
    await db.ops_sanitario_agenda_animais_v2.clear();
    await db.ops_sanitario_agenda_v2.clear();
  });

  it("requires male for cobertura and IA", () => {
    expect(() =>
      buildReproductionGesture({
        fazendaId: "farm-1",
        animalId: "animal-1",
        data: {
          tipo: "cobertura",
          machoId: null,
        },
      }),
    ).toThrowError(EventValidationError);
  });

  it("não cria animal nem agenda para natimorto em parto misto", () => {
    const result = buildReproductionGesture({ fazendaId: "farm-1", animalId: "matrix", eventId: "birth",
      occurredAt: "2026-05-01T15:00:00Z", data: { tipo: "parto", dataParto: "2026-05-01", numeroCrias: 2,
        crias: [{ localId: "live", identificacao: "", sexo: "F", resultado: "vivo" },
          { localId: "stillborn", identificacao: "", resultado: "natimorto" }] } });
    expect(result.calfIds).toEqual(["live"]);
    expect(result.ops.filter(op => op.table === "animais" && op.action === "INSERT")).toHaveLength(1);
    expect(result.sanitarioAgendaV2.every(item => item.animal_id === "live")).toBe(true);
    expect(result.ops.find(op => op.table === "eventos_reproducao")?.record.payload.resultados_crias).toEqual(["vivo", "natimorto"]);
  });

  it("não presume o sexo de uma cria viva", () => {
    expect(() => buildReproductionGesture({ fazendaId: "farm-1", animalId: "matrix", eventId: "birth",
      data: { tipo: "parto", numeroCrias: 1, crias: [{ localId: "live", identificacao: "", resultado: "vivo" }] } }))
      .toThrowError(EventValidationError);
  });

  it("não enfileira agenda neonatal quando falta cutover sanitário aplicado", async () => {
    await seedAnimal("mother-no-cutover");
    vi.stubGlobal("localStorage", { getItem: (key: string) => key === "rebanhosync:sanitario-v2-push" ? "local" : null, setItem: () => undefined });
    const result = await registerReproductionGesture({ fazendaId: "farm-1", animalId: "mother-no-cutover", eventId: "birth-no-cutover",
      data: { tipo: "parto", dataParto: "2026-05-01", numeroCrias: 1, crias: [{ localId: "a1111111-1111-4111-8111-111111111111", identificacao: "", sexo: "F", resultado: "vivo" }] } });
    expect(await db.state_animais.get("a1111111-1111-4111-8111-111111111111")).toBeDefined();
    expect((await db.queue_ops.where("client_tx_id").equals(result.txId).toArray()).filter(op => op.table === "sanitario_v2")).toHaveLength(0);
  });

  it.each([
    ["owner", "APPLIED", 3],
    ["manager", "APPLIED", 3],
    ["cowboy", "APPLIED", 0],
    ["owner", "PREPARED", 0],
  ] as const)("admite agenda neonatal somente com papel %s e cutover %s", async (role, status, count) => {
    await seedAnimal("mother-sanitary-admission");
    vi.stubGlobal("localStorage", { getItem: (key: string) => key === "rebanhosync:sanitario-v2-push" ? "local" : null, setItem: () => undefined });
    await db.local_ownership.update("local-session", { verified_farms: { "farm-1": { role, verified_at: new Date().toISOString() } } });
    await db.sync_sanitario_v2_cutovers.put({ key: "farm-1:3", fazenda_id: "farm-1", contract_version: 3, status,
      prepared_at: new Date().toISOString(), applying_at: null, applied_at: null, failed_at: null, last_error: null, updated_at: new Date().toISOString() });
    const result = await registerReproductionGesture({ fazendaId: "farm-1", animalId: "mother-sanitary-admission", eventId: "birth-sanitary-admission",
      data: { tipo: "parto", dataParto: "2026-05-01", numeroCrias: 1, crias: [{ localId: "a1111111-1111-4111-8111-111111111112", identificacao: "", sexo: "F", resultado: "vivo" }] } });
    expect((await db.queue_ops.where("client_tx_id").equals(result.txId).toArray()).filter(op => op.table === "sanitario_v2")).toHaveLength(count);
    expect(await db.state_animais.get("a1111111-1111-4111-8111-111111111112")).toBeDefined();
  });

  it("aborta o gesto se o cutover mudar entre a conferência e a transação", async () => {
    await seedAnimal("mother-cutover-race");
    vi.stubGlobal("localStorage", { getItem: (key: string) => key === "rebanhosync:sanitario-v2-push" ? "local" : null, setItem: () => undefined });
    await db.local_ownership.update("local-session", { verified_farms: { "farm-1": { role: "owner", verified_at: new Date().toISOString() } } });
    const manifest = { key: "farm-1:3", fazenda_id: "farm-1", contract_version: 3, status: "APPLIED" as const,
      prepared_at: new Date().toISOString(), applying_at: null, applied_at: null, failed_at: null, last_error: null, updated_at: new Date().toISOString() };
    await db.sync_sanitario_v2_cutovers.put(manifest);
    const get = vi.spyOn(db.sync_sanitario_v2_cutovers, "get").mockResolvedValueOnce(manifest).mockResolvedValueOnce(undefined);
    const input = { fazendaId: "farm-1", animalId: "mother-cutover-race", eventId: "birth-cutover-race",
      data: { tipo: "parto" as const, dataParto: "2026-05-01", numeroCrias: 1, crias: [{ localId: "a1111111-1111-4111-8111-111111111113", identificacao: "", sexo: "F" as const, resultado: "vivo" as const }] } };
    await expect(registerReproductionGesture(input)).rejects.toThrow("REPRODUCTION_SANITARY_CONTEXT_CHANGED");
    expect(await db.event_eventos.get(input.eventId)).toBeUndefined();
    expect(await db.state_animais.get(input.data.crias[0].localId)).toBeUndefined();
    get.mockRestore();
    await expect(registerReproductionGesture(input)).resolves.toMatchObject({ eventId: input.eventId });
  });

  it("preserva no parto o sexo informado para natimorto, sem gerar identidade", () => {
    const result = buildReproductionGesture({ fazendaId: "farm-1", animalId: "matrix", eventId: "birth-factual",
      occurredAt: "2026-05-01T15:00:00Z", data: { tipo: "parto", dataParto: "2026-05-01", numeroCrias: 2,
        crias: [{ localId: "dead-known", identificacao: "", sexo: "M", resultado: "natimorto" },
          { localId: "dead-unknown", identificacao: "", resultado: "natimorto" }] } });
    expect(result.calfIds).toEqual([]);
    expect(result.sanitarioAgendaV2).toHaveLength(0);
    expect(result.ops.find(op => op.table === "eventos_reproducao")?.record.payload.detalhes_natimortos).toEqual([{ ordem: 1, sexo: "M" }]);
  });

  it("recusa detalhe de natimorto atribuído a nascimento vivo", () => {
    expect(() => buildReproductionGesture({ fazendaId: "farm-1", animalId: "matrix", eventId: "birth-invalid-stillborn",
      data: { tipo: "parto", dataParto: "2026-05-01", numeroCrias: 1, detalhesNatimortos: [{ ordem: 1, sexo: "M" }],
        crias: [{ localId: "live", identificacao: "", sexo: "F", resultado: "vivo" }] } })).toThrowError(EventValidationError);
  });

  it("recusa sexos conflitantes para o mesmo natimorto", () => {
    expect(() => buildReproductionGesture({ fazendaId: "farm-1", animalId: "matrix", eventId: "birth-conflicting-stillborn",
      data: { tipo: "parto", dataParto: "2026-05-01", numeroCrias: 1, detalhesNatimortos: [{ ordem: 1, sexo: "M" }],
        crias: [{ localId: "stillborn", identificacao: "", sexo: "F", resultado: "natimorto" }] } })).toThrowError(EventValidationError);
  });

  it("não descarta sexo informado quando a lista de detalhes é incompleta", () => {
    expect(() => buildReproductionGesture({ fazendaId: "farm-1", animalId: "matrix", eventId: "birth-incomplete-stillborn",
      data: { tipo: "parto", dataParto: "2026-05-01", numeroCrias: 1, detalhesNatimortos: [],
        crias: [{ localId: "stillborn", identificacao: "", sexo: "F", resultado: "natimorto" }] } })).toThrowError(EventValidationError);
  });

  it("repete parto misto sem criar animal ou agenda para natimorto", async () => {
    await seedAnimal("mixed-mother");
    const input = { fazendaId: "farm-1", animalId: "mixed-mother", eventId: "mixed-birth",
      data: { tipo: "parto" as const, dataParto: "2026-05-01", dataOcorrencia: "2026-05-01", numeroCrias: 2,
        crias: [{ localId: "dead", identificacao: "", resultado: "natimorto" as const },
          { localId: "alive", identificacao: "", sexo: "M" as const, resultado: "vivo" as const }] } };
    const first = await registerReproductionGesture(input);
    const again = await registerReproductionGesture(input);
    expect(again.txId).toBe(first.txId);
    expect(first.calfIds).toEqual(["alive"]);
    expect(await db.state_animais.get("dead")).toBeUndefined();
    expect(await db.ops_sanitario_agenda_animais_v2.count()).toBe(3);
  });

  it("persiste a data efetiva informada e calcula a previsão pelo serviço", async () => {
    await seedAnimal("matrix");
    const built = await prepareReproductionGesture({
      fazendaId: "farm-1", animalId: "matrix", occurredAt: "2026-12-03T12:00:00.000Z",
      data: { tipo: "cobertura", machoId: "bull", dataOcorrencia: "2026-02-28", horaOcorrencia: "09:30" },
    });
    const event = built.ops.find(op => op.table === "eventos");
    const detail = built.ops.find(op => op.table === "eventos_reproducao");
    expect(new Date(event!.record.occurred_at).toLocaleDateString("en-CA")).toBe("2026-02-28");
    expect(detail!.record.payload.data_prevista_parto).toBe("2026-12-08");
  });

  it("interpreta o horário informado na referência de São Paulo", async () => {
    await seedAnimal("matrix");
    const result = await prepareReproductionGesture({ fazendaId: "farm-1", animalId: "matrix", data: { tipo: "IA", machoId: "bull", dataOcorrencia: "2026-02-28", horaOcorrencia: "23:30" } });
    expect(result.ops.find(op => op.table === "eventos")?.record.occurred_at).toBe("2026-03-01T02:30:00.000Z");
    expect(result.ops.find(op => op.table === "eventos_reproducao")?.record.payload.data_prevista_parto).toBe("2026-12-08");
  });

  it("preserva data retrospectiva sem inventar precisão de horário", async () => {
    await seedAnimal("matrix");
    const result = await prepareReproductionGesture({ fazendaId: "farm-1", animalId: "matrix", data: { tipo: "IA", machoId: "bull", dataOcorrencia: "2025-01-01" } });
    const event = result.ops.find(op => op.table === "eventos");
    expect(event?.record.payload.occurrence_precision).toBe("day");
    expect(event?.record.payload.occurrence_date).toBe("2025-01-01");
  });

  it("rejeita datas divergentes de ocorrência e parto", async () => {
    await seedAnimal("matrix");
    await expect(prepareReproductionGesture({
      fazendaId: "farm-1", animalId: "matrix",
      data: { tipo: "parto", dataOcorrencia: "2026-05-01", dataParto: "2026-05-02", numeroCrias: 1 },
    })).rejects.toMatchObject({ issues: expect.arrayContaining([expect.objectContaining({ code: "REPRO_BIRTH_DATE_MISMATCH" })]) });
  });

  it("usa a data retrospectiva do parto como ocorrência de precisão diária", async () => {
    await seedAnimal("matrix");
    const result = await prepareReproductionGesture({
      fazendaId: "farm-1", animalId: "matrix", occurredAt: "2026-12-03T12:00:00.000Z",
      data: { tipo: "parto", dataParto: "2026-05-01", numeroCrias: 1,
        crias: [{ localId: "temporal-calf", identificacao: "", sexo: "F", resultado: "vivo" }] },
    });
    const event = result.ops.find(op => op.table === "eventos")!;
    const calf = result.ops.find(op => op.table === "animais" && op.action === "INSERT")!;
    expect(event.record.payload).toMatchObject({ occurrence_precision: "day", occurrence_date: "2026-05-01" });
    expect(calf.record.data_nascimento).toBe("2026-05-01");
  });

  it("não transforma a hora do registro em horário factual quando a data do parto coincide", async () => {
    await seedAnimal("matrix-daily-birth");
    const result = await prepareReproductionGesture({
      fazendaId: "farm-1", animalId: "matrix-daily-birth", occurredAt: "2026-05-01T17:42:00.000Z",
      data: { tipo: "parto", dataParto: "2026-05-01", numeroCrias: 1,
        crias: [{ localId: "daily-calf", identificacao: "", sexo: "F", resultado: "vivo" }] },
    });
    const event = result.ops.find(op => op.table === "eventos")!;
    expect(event.record.payload).toMatchObject({ occurrence_precision: "day", occurrence_date: "2026-05-01" });
  });

  it("vincula diagnóstico automático ao serviço aberto na data do manejo", async () => {
    await seedAnimal("matrix");
    await seedService({id:"service-before",animalId:"matrix",occurredAt:"2025-01-01T12:00:00Z"});
    const result = await prepareReproductionGesture({fazendaId:"farm-1",animalId:"matrix",data:{tipo:"diagnostico",resultadoDiagnostico:"positivo",episodeLinkMethod:"auto_last_open_service",dataOcorrencia:"2025-02-01"}});
    const detail = result.ops.find(op => op.table === "eventos_reproducao")!;
    expect(detail.record.payload).toMatchObject({episode_evento_id:"service-before",episode_link_method:"auto_last_open_service"});
  });

  it("não usa serviço posterior ao vincular diagnóstico retrospectivo", async () => {
    await seedAnimal("matrix");
    await seedService({id:"service-old",animalId:"matrix",occurredAt:"2025-01-01T12:00:00Z"});
    await seedService({id:"negative-later",animalId:"matrix",tipo:"diagnostico",occurredAt:"2025-03-01T12:00:00Z"});
    await db.event_eventos_reproducao.update("negative-later",{payload:{schema_version:1,resultado:"negativo",episode_evento_id:"service-old"}});
    await seedService({id:"service-new",animalId:"matrix",occurredAt:"2025-04-01T12:00:00Z"});
    const result = await prepareReproductionGesture({fazendaId:"farm-1",animalId:"matrix",data:{tipo:"diagnostico",resultadoDiagnostico:"positivo",episodeLinkMethod:"auto_last_open_service",dataOcorrencia:"2025-02-01"}});
    expect(result.ops.find(op => op.table === "eventos_reproducao")?.record.payload.episode_evento_id).toBe("service-old");
  });

  it("não infere vínculo automático quando serviço e diagnóstico têm ordem diária desconhecida", async () => {
    await seedAnimal("matrix");
    await seedService({id:"service-same-day",animalId:"matrix",occurredAt:"2025-01-01T12:00:00Z"});
    await expect(prepareReproductionGesture({fazendaId:"farm-1",animalId:"matrix",data:{tipo:"diagnostico",resultadoDiagnostico:"negativo",episodeLinkMethod:"auto_last_open_service",dataOcorrencia:"2025-01-01"}})).rejects.toBeInstanceOf(EventValidationError);
  });

  it("não encerra prenhez confirmada ao tentar registrar serviço posterior", async () => {
    await seedAnimal("matrix");
    await db.state_animais.update("matrix", { payload: { taxonomy_facts: { prenhez_confirmada: true, data_prevista_parto: "2026-10-01" } } });
    await seedService({ id: "old-service", animalId: "matrix", occurredAt: "2025-01-01T12:00:00Z" });
    await seedService({ id: "old-diagnosis", animalId: "matrix", tipo: "diagnostico", occurredAt: "2025-02-01T12:00:00Z" });
    await db.event_eventos_reproducao.update("old-diagnosis", { payload: { schema_version: 1, resultado: "positivo", episode_evento_id: "old-service" } });
    await expect(prepareReproductionGesture({
      fazendaId: "farm-1", animalId: "matrix", eventId: "new-service",
      occurredAt: "2026-02-01T12:00:00Z", data: { tipo: "cobertura", machoId: "bull" },
    })).rejects.toBeInstanceOf(EventValidationError);
    expect((await db.state_animais.get("matrix"))?.payload.taxonomy_facts?.prenhez_confirmada).toBe(true);
    expect(await db.event_eventos.get("new-service")).toBeUndefined();
  });

  it("rejeita serviço inserido antes de diagnóstico posterior mesmo se esse diagnóstico encerrar o ciclo", async () => {
    await seedAnimal("matrix");
    await seedService({ id: "old-service", animalId: "matrix", occurredAt: "2025-01-01T12:00:00Z" });
    await seedService({ id: "positive", animalId: "matrix", tipo: "diagnostico", occurredAt: "2025-02-01T12:00:00Z" });
    await db.event_eventos_reproducao.update("positive", { payload: { schema_version: 1, resultado: "positivo", episode_evento_id: "old-service" } });
    await seedService({ id: "negative", animalId: "matrix", tipo: "diagnostico", occurredAt: "2026-03-01T12:00:00Z" });
    await db.event_eventos_reproducao.update("negative", { payload: { schema_version: 1, resultado: "negativo", episode_evento_id: "old-service" } });
    await expect(prepareReproductionGesture({ fazendaId: "farm-1", animalId: "matrix", occurredAt: "2026-02-01T12:00:00Z", data: { tipo: "IA", machoId: "bull" } })).rejects.toBeInstanceOf(EventValidationError);
  });
  it("rejeita serviço retrospectivo que tornaria diagnóstico posterior incompatível com seu ciclo", async () => {
    await seedAnimal("matrix");
    await seedService({ id: "old-service", animalId: "matrix", occurredAt: "2025-01-01T12:00:00Z" });
    await seedService({ id: "later-diagnosis", animalId: "matrix", tipo: "diagnostico", occurredAt: "2025-03-01T12:00:00Z" });
    await db.event_eventos_reproducao.update("later-diagnosis", { payload: { schema_version: 1, resultado: "positivo", episode_evento_id: "old-service" } });
    await expect(prepareReproductionGesture({ fazendaId: "farm-1", animalId: "matrix", eventId: "new-service", occurredAt: "2025-02-01T12:00:00Z", data: { tipo: "IA", machoId: "bull" } })).rejects.toBeInstanceOf(EventValidationError);
  });

  it.each(["2023-12-31", "2999-01-01", "2026-02-30", ""])(
    "rejeita data de manejo inválida %s antes de criar gesto", async (date) => {
      await seedAnimal("matrix");
      await expect(registerReproductionGesture({
        fazendaId: "farm-1", animalId: "matrix",
        data: { tipo: "cobertura", machoId: "bull", dataOcorrencia: date },
      })).rejects.toBeInstanceOf(EventValidationError);
      expect(await db.queue_gestures.count()).toBe(0);
      expect(await db.event_eventos.count()).toBe(0);
    },
  );

  it("builds factual parto without inventing a previous episode", () => {
    const result = buildReproductionGesture({
      fazendaId: "farm-1",
      animalId: "animal-1",
      eventId: "birth-unlinked",
      data: {
        tipo: "parto",
        episodeLinkMethod: "unlinked", crias: [{ localId: "fixture-calf", identificacao: "", sexo: "F" as const, resultado: "vivo" as const }],
      },
    });

    expect(result.ops[1]?.record.payload).not.toHaveProperty("episode_evento_id");
    expect(result.ops[2]?.record.pai_id).toBeNull();
  });

  it("builds a valid diagnostico gesture with linked episode", () => {
    const result = buildReproductionGesture({
      fazendaId: "farm-1",
      animalId: "animal-1",
      data: {
        tipo: "diagnostico",
        resultadoDiagnostico: "positivo",
        dataPrevistaParto: "2026-10-10",
        episodeLinkMethod: "manual",
        episodeEventoId: "evento-servico-1",
      },
    });

    expect(result.ops).toHaveLength(2);
    expect(result.ops[1]?.table).toBe("eventos_reproducao");
    expect(result.ops[1]?.record.payload.resultado).toBe("positivo");
    expect(result.ops[1]?.record.payload.episode_evento_id).toBe(
      "evento-servico-1",
    );
  });

  it("generates DPP automatically for cobertura using service date plus 283 days", async () => {
    const result = await prepareReproductionGesture({
      fazendaId: "farm-1",
      animalId: "animal-1",
      occurredAt: "2026-01-10T10:00:00.000Z",
      data: {
        tipo: "cobertura",
        machoId: "touro-1",
      },
    });

    expect(result.ops[1]?.record.payload.data_prevista_parto).toBe("2026-10-20");
  });

  it("generates DPP automatically for positive diagnostico from linked service", async () => {
    const now = "2026-03-20T10:00:00.000Z";

    await db.event_eventos.add({
      id: "servico-dpp-1",
      fazenda_id: "farm-1",
      dominio: "reproducao",
      occurred_at: "2026-01-10T10:00:00.000Z",
      animal_id: "matriz-1",
      lote_id: "maternidade",
      source_task_id: null,
      source_tx_id: null,
      source_client_op_id: null,
      corrige_evento_id: null,
      observacoes: null,
      payload: {},
      client_id: "client-1",
      client_op_id: "op-dpp-1",
      client_tx_id: "tx-dpp-1",
      client_recorded_at: now,
      server_received_at: now,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    });
    await db.event_eventos_reproducao.add({
      evento_id: "servico-dpp-1",
      fazenda_id: "farm-1",
      tipo: "IA",
      macho_id: "touro-1",
      payload: {
        schema_version: 1,
      },
      client_id: "client-1",
      client_op_id: "op-dpp-1",
      client_tx_id: "tx-dpp-1",
      client_recorded_at: now,
      server_received_at: now,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    });

    const result = await prepareReproductionGesture({
      fazendaId: "farm-1",
      animalId: "matriz-1",
      occurredAt: "2026-03-30T10:00:00.000Z",
      data: {
        tipo: "diagnostico",
        resultadoDiagnostico: "positivo",
        episodeLinkMethod: "manual",
        episodeEventoId: "servico-dpp-1",
      },
    });

    expect(result.ops[1]?.record.payload.data_prevista_parto).toBe("2026-10-20");
  });

  it("adds a taxonomy facts update after positive diagnostico", async () => {
    await seedAnimal("matriz-tax-1");
    await seedService({ id: "service-tax-1", animalId: "matriz-tax-1" });

    const result = await prepareReproductionGesture({
      fazendaId: "farm-1",
      animalId: "matriz-tax-1",
      occurredAt: "2026-03-30T10:00:00.000Z",
      data: {
        tipo: "diagnostico",
        resultadoDiagnostico: "positivo",
        dataPrevistaParto: "2026-11-01",
        episodeEventoId: "service-tax-1",
        episodeLinkMethod: "manual",
      },
    });

    const updateOp = result.ops.find(
      (op) => op.table === "animais" && op.action === "UPDATE",
    );

    expect(updateOp).toBeTruthy();
    expect(updateOp?.record.payload.taxonomy_facts).toMatchObject({
      prenhez_confirmada: true,
      data_prevista_parto: "2026-11-01",
    });
  });

  it("accepts PRENHA linked to IA and preserves explicit DPP", async () => {
    await seedService({ id: "ia-1", animalId: "matriz-ia", tipo: "IA" });

    const result = await prepareReproductionGesture({
      fazendaId: "farm-1",
      animalId: "matriz-ia",
      occurredAt: "2026-02-20T10:00:00.000Z",
      data: {
        tipo: "diagnostico",
        resultadoDiagnostico: "positivo",
        episodeEventoId: "ia-1",
        dataPrevistaParto: "2026-10-25",
      },
    });

    expect(result.projection).toMatchObject({
      status: "PRENHA",
      currentEpisodeId: "ia-1",
      dpp: "2026-10-25",
      dppOrigin: "explicit",
    });
  });

  it.each([
    ["missing service", "missing", "matriz-valid", "farm-1"],
    ["other animal", "other-animal", "matriz-valid", "farm-1"],
    ["other farm", "other-farm", "matriz-valid", "farm-1"],
    ["incompatible type", "diagnosis", "matriz-valid", "farm-1"],
  ])("rejects diagnosis linked to %s", async (_label, serviceId, animalId, farmId) => {
    if (serviceId === "other-animal") {
      await seedService({ id: serviceId, animalId: "matriz-other" });
    } else if (serviceId === "other-farm") {
      await seedService({ id: serviceId, animalId, fazendaId: "farm-other" });
    } else if (serviceId === "diagnosis") {
      await seedService({ id: serviceId, animalId, tipo: "diagnostico" });
    }

    await expect(
      prepareReproductionGesture({
        fazendaId: farmId,
        animalId,
        occurredAt: "2026-02-20T10:00:00.000Z",
        data: {
          tipo: "diagnostico",
          resultadoDiagnostico: "positivo",
          episodeEventoId: serviceId,
        },
      }),
    ).rejects.toBeInstanceOf(EventValidationError);
  });

  it("keeps VAZIA as history and clears pregnancy cache without creating agenda", async () => {
    await seedAnimal("matriz-vazia");
    await seedService({ id: "service-vazia", animalId: "matriz-vazia" });
    await registerReproductionGesture({
      fazendaId: "farm-1",
      animalId: "matriz-vazia",
      eventId: "diag-prenha",
      occurredAt: "2026-02-15T10:00:00.000Z",
      data: {
        tipo: "diagnostico",
        resultadoDiagnostico: "positivo",
        episodeEventoId: "service-vazia",
      },
    });

    const result = await registerReproductionGesture({
      fazendaId: "farm-1",
      animalId: "matriz-vazia",
      eventId: "diag-vazia",
      occurredAt: "2026-02-20T10:00:00.000Z",
      data: {
        tipo: "diagnostico",
        resultadoDiagnostico: "negativo",
        episodeEventoId: "service-vazia",
        dataPrevistaParto: "2026-12-31",
      },
    });

    expect(result.projection).toMatchObject({ status: "VAZIA", dpp: null });
    expect(await db.event_eventos.get("service-vazia")).toBeDefined();
    expect(await db.event_eventos.get("diag-vazia")).toBeDefined();
    expect(
      (await db.event_eventos_reproducao.get("diag-vazia"))?.payload,
    ).not.toHaveProperty("data_prevista_parto");
    const taxonomyFacts = (await db.state_animais.get("matriz-vazia"))?.payload
      .taxonomy_facts;
    expect(taxonomyFacts).toMatchObject({ prenhez_confirmada: false });
    expect(taxonomyFacts).not.toHaveProperty("data_prevista_parto");
    expect(await db.state_agenda_itens.count()).toBe(0);
  });

  it("retries the same event identity without duplicating fact or queue", async () => {
    await seedService({ id: "service-retry", animalId: "matriz-retry" });
    const input = {
      fazendaId: "farm-1",
      animalId: "matriz-retry",
      eventId: "diag-retry",
      occurredAt: "2026-02-20T10:00:00.000Z",
      data: {
        tipo: "diagnostico" as const,
        resultadoDiagnostico: "positivo",
        episodeEventoId: "service-retry",
      },
    };

    const first = await registerReproductionGesture(input);
    const counts = {
      events: await db.event_eventos.count(),
      details: await db.event_eventos_reproducao.count(),
      queue: await db.queue_ops.count(),
    };
    const second = await registerReproductionGesture(input);

    expect(second.txId).toBe(first.txId);
    expect(await db.event_eventos.count()).toBe(counts.events);
    expect(await db.event_eventos_reproducao.count()).toBe(counts.details);
    expect(await db.queue_ops.count()).toBe(counts.queue);
  });

  it("rejects different content with the same event identity", async () => {
    await seedService({ id: "service-conflict", animalId: "matriz-conflict" });
    const baseInput = {
      fazendaId: "farm-1",
      animalId: "matriz-conflict",
      eventId: "diag-conflict",
      occurredAt: "2026-02-20T10:00:00.000Z",
      data: {
        tipo: "diagnostico" as const,
        resultadoDiagnostico: "positivo",
        episodeEventoId: "service-conflict",
      },
    };
    await registerReproductionGesture(baseInput);

    await expect(
      registerReproductionGesture({
        ...baseInput,
        data: { ...baseInput.data, resultadoDiagnostico: "negativo" },
      }),
    ).rejects.toMatchObject({
      issues: [expect.objectContaining({ code: "REPRO_OPERATION_IDENTITY_CONFLICT" })],
    });
  });

  it("rolls back event, detail, cache and queue when the Dexie transaction fails", async () => {
    await seedAnimal("matriz-rollback");
    await seedService({ id: "service-rollback", animalId: "matriz-rollback" });
    const failDetail = () => {
      throw new Error("forced detail failure");
    };
    db.event_eventos_reproducao.hook("creating", failDetail);

    try {
      await expect(
        registerReproductionGesture({
          fazendaId: "farm-1",
          animalId: "matriz-rollback",
          eventId: "diag-rollback",
          occurredAt: "2026-02-20T10:00:00.000Z",
          data: {
            tipo: "diagnostico",
            resultadoDiagnostico: "positivo",
            episodeEventoId: "service-rollback",
          },
        }),
      ).rejects.toThrow("forced detail failure");
    } finally {
      db.event_eventos_reproducao.hook("creating").unsubscribe(failDetail);
    }

    expect(await db.event_eventos.get("diag-rollback")).toBeUndefined();
    expect(
      await db.event_eventos_reproducao.get("diag-rollback"),
    ).toBeUndefined();
    expect(
      (await db.state_animais.get("matriz-rollback"))?.payload.taxonomy_facts,
    ).toBeUndefined();
    expect(await db.queue_ops.count()).toBe(0);
    expect(await db.queue_gestures.count()).toBe(0);
  });

  it("adds a taxonomy facts update after parto", async () => {
    await seedAnimal("matriz-tax-2");

    const result = await prepareReproductionGesture({
      fazendaId: "farm-1",
      animalId: "matriz-tax-2",
      occurredAt: "2026-03-30T10:00:00.000Z",
      data: {
        tipo: "parto",
        dataParto: "2026-03-30",
        numeroCrias: 1, crias: [{ localId: "00000000-0000-4000-8000-000000000001", identificacao: "", sexo: "F" as const, resultado: "vivo" as const }],
      },
    });

    const updateOp = result.ops.find(
      (op) => op.table === "animais" && op.action === "UPDATE",
    );

    expect(updateOp).toBeTruthy();
    expect(updateOp?.record.payload.taxonomy_facts).toMatchObject({
      prenhez_confirmada: false,
      data_ultimo_parto: "2026-03-30",
    });
    expect(updateOp?.record.payload.taxonomy_facts).not.toHaveProperty("em_lactacao");
    expect(updateOp?.record.payload.taxonomy_facts).not.toHaveProperty("secagem_realizada");
    expect(result.projection).toMatchObject({
      status: "PARIDA_PUERPERIO",
      currentEpisodeId: null,
      dpp: null,
      lastBirthDate: "2026-03-30",
      inconsistency: "PARTO_WITHOUT_EPISODE",
    });
  });

  it("preserva situação de lactação já registrada ao lançar parto retrospectivo", async () => {
    await seedAnimal("mother-lactation-fact");
    await db.state_animais.update("mother-lactation-fact", { payload: { taxonomy_facts: { schema_version: 1, em_lactacao: false, secagem_realizada: true } } } as never);
    const result = await prepareReproductionGesture({ fazendaId: "farm-1", animalId: "mother-lactation-fact", data: { tipo: "parto", dataParto: "2026-03-30", numeroCrias: 1, crias: [{ localId: "calf-lactation", identificacao: "", sexo: "F", resultado: "vivo" }] } });
    expect(result.ops.find(op => op.table === "animais" && op.action === "UPDATE")?.record.payload.taxonomy_facts).toMatchObject({ em_lactacao: false, secagem_realizada: true });
  });

  it("creates calf insert ops on parto with maternal and paternal linkage", () => {
    const result = buildReproductionGesture({
      fazendaId: "farm-1",
      animalId: "matriz-1",
      animalIdentificacao: "MAT-001",
      loteId: "maternidade",
      paiId: "touro-1",
      data: {
        tipo: "parto",
        dataParto: "2026-03-30",
        numeroCrias: 1,
        episodeLinkMethod: "manual",
        episodeEventoId: "servico-1",
        crias: [
          {
            resultado: "vivo" as const, localId: "cria-1",
            identificacao: "BZ-001",
            sexo: "F",
            nome: "Aurora",
          },
        ],
      },
    });

    expect(result.ops).toHaveLength(3);
    expect(result.ops[2]?.table).toBe("animais");
    expect(result.ops[2]?.record.identificacao).toBe("BZ-001");
    expect(result.ops[2]?.record.mae_id).toBe("matriz-1");
    expect(result.ops[2]?.record.pai_id).toBe("touro-1");
    expect(result.ops[2]?.record.origem).toBe("nascimento");
    expect(result.ops[2]?.record.payload.birth_event_id).toBe(result.eventId);
    expect(
      result.ops.some(
        (op) => op.table === "agenda_itens" && op.record.dominio === "sanitario",
      ),
    ).toBe(false);
    expect(result.sanitarioAgendaV2).toHaveLength(3);
    expect(result.sanitarioAgendaV2[0]?.agenda.metadata).toMatchObject({
      schedule_kind: "once_daily_three_days",
      total_days: 3,
    });
    expect(
      result.sanitarioAgendaV2.map(({ agenda }) => agenda.data_programada),
    ).toEqual([
      "2026-03-30",
      "2026-03-31",
      "2026-04-01",
    ]);
    expect(
      result.sanitarioAgendaV2.map(({ agenda }) => [
        agenda.metadata.schedule_day_offset,
        agenda.metadata.schedule_slot,
      ]),
    ).toEqual([
      [0, "diario"],
      [1, "diario"],
      [2, "diario"],
    ]);
  });

  it("queues the three daily neonatal intents with the canonical sanitario_v2 create_agenda command", async () => {
    vi.stubGlobal("localStorage", { getItem: (key: string) => key === "rebanhosync:sanitario-v2-push" ? "local" : null, setItem: () => undefined });
    await db.local_ownership.update("local-session", { verified_farms: { "farm-1": { role: "owner", verified_at: new Date().toISOString() } } });
    await db.sync_sanitario_v2_cutovers.put({ key: "farm-1:3", fazenda_id: "farm-1", contract_version: 3, status: "APPLIED", prepared_at: new Date().toISOString(), applying_at: null, applied_at: null, failed_at: null, last_error: null, updated_at: new Date().toISOString() });
    const built = buildReproductionGesture({
      fazendaId: "farm-1",
      animalId: "matriz-command",
      animalIdentificacao: "MAT-COMMAND",
      eventId: "birth-command",
      occurredAt: "2026-03-30T10:00:00.000Z",
      data: {
        tipo: "parto",
        dataParto: "2026-03-30",
        numeroCrias: 1, crias: [{ localId: "00000000-0000-4000-8000-000000000001", identificacao: "", sexo: "F" as const, resultado: "vivo" as const }],
      },
    });

    const txId = await createGesture("farm-1", built.ops, {
      sanitarioAgendaV2: built.sanitarioAgendaV2,
      enqueueSanitarioAgendaV2: true,
    });
    const queue = await db.queue_ops
      .where("client_tx_id")
      .equals(txId)
      .sortBy("op_order");
    const agendaCommands = queue.filter((op) => op.table === "sanitario_v2");
    const calfOp = queue.find((op) => op.table === "reproduction_v1");

    expect(agendaCommands).toHaveLength(3);
    expect(
      agendaCommands.every(
        (op) =>
          op.record.domain === "sanitario_v2" &&
          op.record.command === "create_agenda" &&
          op.record.payload.animal_ids.length === 1,
      ),
    ).toBe(true);
    expect(
      agendaCommands.every(
        (op) => (op.op_order ?? -1) > (calfOp?.op_order ?? Number.MAX_SAFE_INTEGER),
      ),
    ).toBe(true);
  });

  it("preserves a linked service without assuming its sire is the father", async () => {
    const now = "2026-03-20T10:00:00.000Z";
    await seedAnimal("matriz-1");

    await db.event_eventos.add({
      id: "servico-1",
      fazenda_id: "farm-1",
      dominio: "reproducao",
      occurred_at: "2026-01-10T10:00:00.000Z",
      animal_id: "matriz-1",
      lote_id: "maternidade",
      source_task_id: null,
      source_tx_id: null,
      source_client_op_id: null,
      corrige_evento_id: null,
      observacoes: null,
      payload: {},
      client_id: "client-1",
      client_op_id: "op-1",
      client_tx_id: "tx-1",
      client_recorded_at: now,
      server_received_at: now,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    });
    await db.event_eventos_reproducao.add({
      evento_id: "servico-1",
      fazenda_id: "farm-1",
      tipo: "cobertura",
      macho_id: "touro-9",
      payload: {
        schema_version: 1,
      },
      client_id: "client-1",
      client_op_id: "op-1",
      client_tx_id: "tx-1",
      client_recorded_at: now,
      server_received_at: now,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    });

    const result = await prepareReproductionGesture({
      fazendaId: "farm-1",
      animalId: "matriz-1",
      animalIdentificacao: "MAT-001",
      loteId: "maternidade",
      occurredAt: "2026-03-30T10:00:00.000Z",
      data: {
        tipo: "parto",
        dataParto: "2026-03-30",
        numeroCrias: 1,
        crias: [{
          resultado: "vivo" as const, localId: "cria-unica",
          identificacao: "BZ-105",
          sexo: "F",
          especie: "bovino",
          raca: "nelore",
        }],
        episodeLinkMethod: "manual",
        episodeEventoId: "servico-1",
      },
    });

    expect(result.ops[2]?.table).toBe("animais");
    expect(result.ops[2]?.record.pai_id).toBeNull();
    expect(result.ops[2]?.record.mae_id).toBe("matriz-1");
    expect(result.ops[2]?.record.especie).toBe("bovino");
    expect(result.ops[2]?.record.raca).toBe("nelore");
  });

  it("não transforma o reprodutor do serviço em paternidade confirmada", async () => {
    await seedAnimal("mother-unknown-sire");
    await seedService({ id: "service-unknown-sire", animalId: "mother-unknown-sire", occurredAt: "2025-07-22T15:00:00Z" });
    const built = await prepareReproductionGesture({ fazendaId: "farm-1", animalId: "mother-unknown-sire",
      data: { tipo: "parto", dataOcorrencia: "2026-05-01", dataParto: "2026-05-01", episodeEventoId: "service-unknown-sire",
        numeroCrias: 1, crias: [{ localId: "calf-unknown-sire", identificacao: "", sexo: "F", resultado: "vivo" }] } });
    expect(built.ops.find(op => op.table === "animais" && op.action === "INSERT")?.record.pai_id).toBeNull();
  });

  it("vincula à cria somente o pai explicitamente confirmado no parto", async () => {
    await seedAnimal("mother-confirmed-sire");
    await seedAnimal("confirmed-sire");
    await db.state_animais.update("confirmed-sire", { sexo: "M", status: "vendido" });
    await seedService({ id: "service-confirmed-sire", animalId: "mother-confirmed-sire", occurredAt: "2025-07-22T15:00:00Z" });
    const built = await prepareReproductionGesture({ fazendaId: "farm-1", animalId: "mother-confirmed-sire",
      data: { tipo: "parto", machoId: "confirmed-sire", dataOcorrencia: "2026-05-01", dataParto: "2026-05-01", episodeEventoId: "service-confirmed-sire",
        numeroCrias: 1, crias: [{ localId: "calf-confirmed-sire", identificacao: "", sexo: "F", resultado: "vivo" }] } });
    expect(built.ops.find(op => op.table === "animais" && op.action === "INSERT")?.record.pai_id).toBe("confirmed-sire");
    expect(built.ops.find(op => op.table === "eventos_reproducao")?.record.macho_id).toBe("confirmed-sire");
  });

  it.each([
    { sexo: "F" as const },
    { sexo: "M" as const, fazenda_id: "other-farm" },
    { sexo: "M" as const, data_nascimento: "2026-05-02" },
  ])("rejeita pai confirmado incompatível antes de materializar o parto: %j", async (sire) => {
    await seedAnimal("mother-invalid-sire");
    await seedAnimal("invalid-sire");
    await db.state_animais.update("invalid-sire", sire);
    await seedService({ id: "service-invalid-sire", animalId: "mother-invalid-sire", occurredAt: "2025-07-22T15:00:00Z" });
    await expect(prepareReproductionGesture({ fazendaId: "farm-1", animalId: "mother-invalid-sire", data: { tipo: "parto", machoId: "invalid-sire", dataOcorrencia: "2026-05-01", dataParto: "2026-05-01", episodeEventoId: "service-invalid-sire", numeroCrias: 1, crias: [{ localId: "calf-invalid-sire", identificacao: "", sexo: "F", resultado: "vivo" }] } })).rejects.toMatchObject({ issues: expect.arrayContaining([expect.objectContaining({ code: "REPRO_PARTO_SIRE_INVALID" })]) });
  });

  it.each([{ especie: "invalid" }, { raca: "invalid" }])("rejects unsupported calf taxonomy %j before writing", async (taxonomy) => {
    await seedAnimal("mother-taxonomy");
    await expect(registerReproductionGesture({
      fazendaId: "farm-1", animalId: "mother-taxonomy", eventId: "birth-taxonomy",
      occurredAt: "2026-03-30T12:00:00Z",
      data: { tipo: "parto", dataParto: "2026-03-30", numeroCrias: 1,
        crias: [{ resultado: "vivo" as const, localId: "calf-taxonomy", identificacao: "C1", sexo: "F", ...taxonomy } as never] },
    })).rejects.toThrow();
    expect(await db.event_eventos.count()).toBe(0);
    expect(await db.queue_ops.count()).toBe(0);
  });

  it("inherits maternal species, preserves legacy replay, and rejects explicit species changes", async () => {
    await seedAnimal("mother-species");
    const input = {
      fazendaId: "farm-1", animalId: "mother-species", eventId: "birth-species",
      occurredAt: "2026-03-30T12:00:00Z",
      data: { tipo: "parto" as const, dataParto: "2026-03-30", numeroCrias: 1,
        crias: [{ resultado: "vivo" as const, localId: "calf-species", identificacao: "C1", sexo: "F" as const }] },
    };
    const first = await registerReproductionGesture(input);
    expect((await db.state_animais.get("calf-species"))?.especie).toBe("bovino");
    await expect(registerReproductionGesture({ ...input, data: { ...input.data,
      crias: [{ ...input.data.crias[0], especie: "bubalino" }] } })).rejects.toThrow();
    await db.state_animais.update("calf-species", { especie: null });
    expect((await registerReproductionGesture(input)).txId).toBe(first.txId);
    expect((await db.state_animais.get("calf-species"))?.especie).toBeNull();
  });

  it("rechecks caller context after asynchronous preparation before committing a birth", async () => {
    await seedAnimal("mother-context");
    let checks = 0;
    await expect(registerReproductionGesture({ fazendaId: "farm-1", animalId: "mother-context",
      data: { tipo: "parto", dataParto: "2026-03-30", numeroCrias: 1, crias: [{ localId: "fixture-calf", identificacao: "", sexo: "F" as const, resultado: "vivo" as const }] } },
      { validateContext: () => { if (++checks > 1) throw new Error("FARM_CHANGED"); } },
    )).rejects.toThrow("FARM_CHANGED");
    expect(await db.event_eventos.count()).toBe(0);
    expect(await db.queue_ops.count()).toBe(0);
  });

  it("returns calf ids after registering parto", async () => {
    await seedAnimal("matriz-1");
    const result = await registerReproductionGesture({
      fazendaId: "farm-1",
      animalId: "matriz-1",
      animalIdentificacao: "MAT-001",
      loteId: "maternidade",
      data: {
        tipo: "parto",
        dataParto: "2026-03-30",
        numeroCrias: 2,
        crias: [
          {
            resultado: "vivo" as const, localId: "cria-a",
            identificacao: "BZ-101",
            sexo: "F",
          },
          {
            resultado: "vivo" as const, localId: "cria-b",
            identificacao: "BZ-102",
            sexo: "M",
          },
        ],
      },
    });

    expect(result.eventId).toBeTruthy();
    expect(result.txId).toBeTruthy();
    expect(result.calfIds).toEqual(["cria-a", "cria-b"]);

    const calves = await db.state_animais.bulkGet(result.calfIds);
    expect(calves[0]?.created_at).toBe(calves[0]?.client_recorded_at);
    expect(calves[0]?.data_nascimento).toBe("2026-03-30");
    expect(calves[0]?.mae_id).toBe("matriz-1");
    expect(calves[1]?.identificacao).toBe("BZ-102");
    expect(calves[0]?.pai_id).toBeNull();
    expect(calves[0]?.payload.birth_event_id).toBe(result.eventId);
    expect(await db.ops_sanitario_agenda_v2.count()).toBe(6);
    expect(await db.ops_sanitario_agenda_animais_v2.count()).toBe(6);
    expect(await db.state_agenda_itens.count()).toBe(0);
    const agendaAnimals = await db.ops_sanitario_agenda_animais_v2.toArray();
    expect(
      agendaAnimals.filter((item) => item.animal_id === "cria-a"),
    ).toHaveLength(3);
    expect(
      agendaAnimals.filter((item) => item.animal_id === "cria-b"),
    ).toHaveLength(3);
  });

  it("ends the current pregnancy projection and preserves its factual history", async () => {
    await seedAnimal("matriz-prenha");
    await seedService({ id: "service-parto", animalId: "matriz-prenha" });
    await registerReproductionGesture({
      fazendaId: "farm-1",
      animalId: "matriz-prenha",
      eventId: "diag-parto",
      occurredAt: "2026-02-20T10:00:00.000Z",
      data: {
        tipo: "diagnostico",
        resultadoDiagnostico: "positivo",
        episodeEventoId: "service-parto",
      },
    });

    const result = await registerReproductionGesture({
      fazendaId: "farm-1",
      animalId: "matriz-prenha",
      eventId: "birth-parto",
      occurredAt: "2026-07-20T10:00:00.000Z",
      data: { tipo: "parto", dataParto: "2026-07-20", numeroCrias: 1, crias: [{ localId: "fixture-calf", identificacao: "", sexo: "F" as const, resultado: "vivo" as const }] },
    });

    expect(result.projection).toMatchObject({
      status: "PARIDA_PUERPERIO",
      currentEpisodeId: null,
      dpp: null,
      lastBirthDate: "2026-07-20",
      inconsistency: null,
    });
    expect(await db.event_eventos.get("service-parto")).toBeDefined();
    expect(await db.event_eventos.get("diag-parto")).toBeDefined();
    expect(
      (await db.event_eventos_reproducao.get("birth-parto"))?.payload,
    ).toMatchObject({ episode_evento_id: "service-parto" });
    const taxonomyFacts = (await db.state_animais.get("matriz-prenha"))?.payload
      .taxonomy_facts;
    const projectionOp = (await db.queue_ops.where("client_tx_id").equals(result.txId).toArray()).find(op => op.table === "animais" && op.action === "UPDATE");
    expect((await db.state_animais.get("matriz-prenha"))?.updated_at).toBe(projectionOp?.record.client_recorded_at);
    expect(taxonomyFacts).toMatchObject({
      prenhez_confirmada: false,
      data_ultimo_parto: "2026-07-20",
    });
    expect(taxonomyFacts).not.toHaveProperty("data_prevista_parto");
  });

  it("replays a historical birth after a later service without changing its episode", async () => {
    await seedAnimal("matriz-historical-birth-replay");
    await seedService({
      id: "service-historical-birth",
      animalId: "matriz-historical-birth-replay",
      occurredAt: "2026-01-10T10:00:00.000Z",
    });
    const birthInput = {
      fazendaId: "farm-1",
      animalId: "matriz-historical-birth-replay",
      eventId: "birth-historical-replay",
      occurredAt: "2026-10-20T10:00:00.000Z",
      data: {
        tipo: "parto" as const,
        dataParto: "2026-10-20",
        numeroCrias: 1, crias: [{ localId: "fixture-calf", identificacao: "", sexo: "F" as const, resultado: "vivo" as const }],
        episodeEventoId: "service-historical-birth",
        episodeLinkMethod: "manual" as const,
      },
    };
    const first = await registerReproductionGesture(birthInput);
    await seedService({
      id: "service-after-historical-birth",
      animalId: "matriz-historical-birth-replay",
      occurredAt: "2026-11-01T10:00:00.000Z",
    });

    const replay = await registerReproductionGesture(birthInput);

    expect(replay.txId).toBe(first.txId);
    expect(replay.calfIds).toEqual(first.calfIds);
    expect(await db.event_eventos.count()).toBe(3);
    expect(await db.event_eventos_reproducao.count()).toBe(3);
    expect(await db.state_animais.count()).toBe(2);
  });

  it("vincula parto retrospectivo ao serviço vigente na data, não ao serviço posterior", async () => {
    await seedAnimal("matrix-retrospective");
    await seedService({ id: "service-before", animalId: "matrix-retrospective", occurredAt: "2025-07-22T15:00:00Z" });
    await seedService({ id: "service-after", animalId: "matrix-retrospective", occurredAt: "2026-08-01T15:00:00Z" });
    const built = await prepareReproductionGesture({ fazendaId: "farm-1", animalId: "matrix-retrospective",
      data: { tipo: "parto", dataParto: "2026-05-01", dataOcorrencia: "2026-05-01", numeroCrias: 1,
        episodeLinkMethod: "auto_last_open_service", crias: [{ localId: "calf-retrospective", identificacao: "", sexo: "F", resultado: "vivo" }] } });
    expect(built.ops.find(op => op.table === "eventos_reproducao")?.record.payload.episode_evento_id).toBe("service-before");
    expect(built.ops.find(op => op.table === "animais" && op.action === "UPDATE")?.record.payload.taxonomy_facts).toMatchObject({
      data_ultimo_parto: "2026-05-01",
    });
  });

  it("preserva prenhez posterior ao projetar parto retrospectivo", async () => {
    await seedAnimal("matrix-later-pregnancy");
    await seedService({ id: "service-older", animalId: "matrix-later-pregnancy", occurredAt: "2025-07-22T15:00:00Z" });
    await seedService({ id: "service-later", animalId: "matrix-later-pregnancy", occurredAt: "2026-06-01T15:00:00Z" });
    await registerReproductionGesture({ fazendaId: "farm-1", animalId: "matrix-later-pregnancy", eventId: "diagnosis-later",
      occurredAt: "2026-07-20T15:00:00Z", data: { tipo: "diagnostico", resultadoDiagnostico: "positivo", episodeEventoId: "service-later", dataPrevistaParto: "2027-03-11" } });
    const built = await prepareReproductionGesture({ fazendaId: "farm-1", animalId: "matrix-later-pregnancy",
      data: { tipo: "parto", dataParto: "2026-05-01", dataOcorrencia: "2026-05-01", numeroCrias: 1,
        episodeLinkMethod: "auto_last_open_service", crias: [{ localId: "calf-later-pregnancy", identificacao: "", sexo: "F", resultado: "vivo" }] } });
    expect(built.projection).toMatchObject({ status: "PRENHA", currentEpisodeId: "service-later" });
    expect(built.ops.find(op => op.table === "animais" && op.action === "UPDATE")?.record.payload.taxonomy_facts).toMatchObject({
      data_ultimo_parto: "2026-05-01", prenhez_confirmada: true, data_prevista_parto: "2027-03-11",
    });
  });

  it("retries a twin birth without duplicating event, calves, agenda or queue", async () => {
    await seedAnimal("matriz-gemeos");
    const input = {
      fazendaId: "farm-1",
      animalId: "matriz-gemeos",
      eventId: "birth-twins",
      occurredAt: "2026-07-20T10:00:00.000Z",
      data: { tipo: "parto" as const, dataParto: "2026-07-20", numeroCrias: 2, crias: [{ localId: "fixture-calf-1", identificacao: "", sexo: "F" as const, resultado: "vivo" as const }, { localId: "fixture-calf-2", identificacao: "", sexo: "M" as const, resultado: "vivo" as const }] },
    };

    const first = await registerReproductionGesture(input);
    const counts = {
      events: await db.event_eventos.count(),
      details: await db.event_eventos_reproducao.count(),
      animals: await db.state_animais.count(),
      agenda: await db.ops_sanitario_agenda_v2.count(),
      agendaAnimals: await db.ops_sanitario_agenda_animais_v2.count(),
      queue: await db.queue_ops.count(),
    };
    const second = await registerReproductionGesture(input);

    expect(first.calfIds).toHaveLength(2);
    expect(new Set(first.calfIds).size).toBe(2);
    expect(second).toMatchObject({ txId: first.txId, calfIds: first.calfIds });
    expect(await db.event_eventos.count()).toBe(counts.events);
    expect(await db.event_eventos_reproducao.count()).toBe(counts.details);
    expect(await db.state_animais.count()).toBe(counts.animals);
    expect(await db.ops_sanitario_agenda_v2.count()).toBe(counts.agenda);
    expect(await db.ops_sanitario_agenda_animais_v2.count()).toBe(
      counts.agendaAnimals,
    );
    expect(await db.state_agenda_itens.count()).toBe(0);
    expect(await db.queue_ops.count()).toBe(counts.queue);
  });

  it("accepts equivalent timestamp representations on birth replay without duplicates", async () => {
    await seedAnimal("matriz-timestamp-equivalent");
    const input = {
      fazendaId: "farm-1",
      animalId: "matriz-timestamp-equivalent",
      eventId: "birth-timestamp-equivalent",
      occurredAt: "2026-08-07T10:00:00.000Z",
      data: {
        tipo: "parto" as const,
        dataParto: "2026-08-07",
        dataOcorrencia: "2026-08-07", horaOcorrencia: "07:00",
        numeroCrias: 1,
        crias: [{
          resultado: "vivo" as const, localId: "calf-timestamp-equivalent",
          identificacao: "C-TIMESTAMP",
          sexo: "F" as const,
        }],
      },
    };
    const first = await registerReproductionGesture(input);
    const counts = {
      events: await db.event_eventos.count(),
      details: await db.event_eventos_reproducao.count(),
      animals: await db.state_animais.count(),
      agendas: await db.ops_sanitario_agenda_v2.count(),
      agendaAnimals: await db.ops_sanitario_agenda_animais_v2.count(),
      queue: await db.queue_ops.count(),
    };

    await db.event_eventos.update(input.eventId, {
      occurred_at: "2026-08-07 10:00:00+00",
    });
    const normalizedReplay = await registerReproductionGesture(input);
    await db.event_eventos.update(input.eventId, {
      occurred_at: "2026-08-07T07:00:00-03:00",
    });
    const offsetReplay = await registerReproductionGesture(input);

    expect(normalizedReplay.txId).toBe(first.txId);
    expect(offsetReplay.txId).toBe(first.txId);
    expect(await db.event_eventos.count()).toBe(counts.events);
    expect(await db.event_eventos_reproducao.count()).toBe(counts.details);
    expect(await db.state_animais.count()).toBe(counts.animals);
    expect(await db.ops_sanitario_agenda_v2.count()).toBe(counts.agendas);
    expect(await db.ops_sanitario_agenda_animais_v2.count()).toBe(
      counts.agendaAnimals,
    );
    expect(await db.queue_ops.count()).toBe(counts.queue);
    expect(counts.agendas).toBe(3);
    expect(counts.agendaAnimals).toBe(3);
  });

  it("rejects a genuinely different timestamp on replay", async () => {
    await seedAnimal("matriz-timestamp-different");
    const input = {
      fazendaId: "farm-1",
      animalId: "matriz-timestamp-different",
      eventId: "birth-timestamp-different",
      occurredAt: "2026-08-07T10:00:00.000Z",
      data: { tipo: "parto" as const, dataParto: "2026-08-07", dataOcorrencia: "2026-08-07", horaOcorrencia: "07:00", numeroCrias: 1, crias: [{ localId: "fixture-calf", identificacao: "", sexo: "F" as const, resultado: "vivo" as const }] },
    };
    await registerReproductionGesture(input);
    await db.event_eventos.update(input.eventId, {
      occurred_at: "2026-08-07T10:00:01.000Z",
    });

    await expect(registerReproductionGesture(input)).rejects.toMatchObject({
      issues: [
        expect.objectContaining({ code: "REPRO_OPERATION_IDENTITY_CONFLICT" }),
      ],
    });
  });

  it("does not treat an invalid timestamp as equivalent on replay", async () => {
    await seedAnimal("matriz-timestamp-invalid");
    const input = {
      fazendaId: "farm-1",
      animalId: "matriz-timestamp-invalid",
      eventId: "birth-timestamp-invalid",
      occurredAt: "2026-08-07T10:00:00.000Z",
      data: { tipo: "parto" as const, dataParto: "2026-08-07", dataOcorrencia: "2026-08-07", horaOcorrencia: "07:00", numeroCrias: 1, crias: [{ localId: "fixture-calf", identificacao: "", sexo: "F" as const, resultado: "vivo" as const }] },
    };
    await registerReproductionGesture(input);
    await db.event_eventos.update(input.eventId, { occurred_at: "invalid" });

    await expect(registerReproductionGesture(input)).rejects.toMatchObject({
      issues: [
        expect.objectContaining({ code: "REPRO_OPERATION_IDENTITY_CONFLICT" }),
      ],
    });
  });

  it("rejects divergent calf content with the same birth identity", async () => {
    await seedAnimal("matriz-birth-conflict");
    const baseInput = {
      fazendaId: "farm-1",
      animalId: "matriz-birth-conflict",
      eventId: "birth-conflict",
      occurredAt: "2026-07-20T10:00:00.000Z",
      data: {
        tipo: "parto" as const,
        dataParto: "2026-07-20",
        numeroCrias: 1,
        crias: [{ resultado: "vivo" as const, localId: "calf-conflict", identificacao: "C-1", sexo: "F" as const }],
      },
    };
    await registerReproductionGesture(baseInput);

    await expect(
      registerReproductionGesture({
        ...baseInput,
        data: {
          ...baseInput.data,
          crias: [{ ...baseInput.data.crias[0], identificacao: "C-2" }],
        },
      }),
    ).rejects.toMatchObject({
      issues: [expect.objectContaining({ code: "REPRO_OPERATION_IDENTITY_CONFLICT" })],
    });
  });

  it("rolls back the complete birth gesture when neonatal agenda persistence fails", async () => {
    await seedAnimal("matriz-birth-rollback");
    const failAgenda = () => {
      throw new Error("forced neonatal agenda failure");
    };
    db.ops_sanitario_agenda_v2.hook("creating", failAgenda);

    try {
      await expect(
        registerReproductionGesture({
          fazendaId: "farm-1",
          animalId: "matriz-birth-rollback",
          eventId: "birth-rollback",
          occurredAt: "2026-07-20T10:00:00.000Z",
          data: { tipo: "parto", dataParto: "2026-07-20", numeroCrias: 1, crias: [{ localId: "fixture-calf", identificacao: "", sexo: "F" as const, resultado: "vivo" as const }] },
        }),
      ).rejects.toThrow("forced neonatal agenda failure");
    } finally {
      db.ops_sanitario_agenda_v2.hook("creating").unsubscribe(failAgenda);
    }

    expect(await db.event_eventos.get("birth-rollback")).toBeUndefined();
    expect(await db.event_eventos_reproducao.get("birth-rollback")).toBeUndefined();
    expect(
      await db.state_animais
        .filter((animal) => getBirthEventId(animal.payload) === "birth-rollback")
        .count(),
    ).toBe(0);
    expect(await db.state_agenda_itens.count()).toBe(0);
    expect(await db.ops_sanitario_agenda_v2.count()).toBe(0);
    expect(await db.ops_sanitario_agenda_animais_v2.count()).toBe(0);
    expect(await db.queue_ops.count()).toBe(0);
    expect(await db.queue_gestures.count()).toBe(0);
    expect(
      (await db.state_animais.get("matriz-birth-rollback"))?.payload.taxonomy_facts,
    ).toBeUndefined();
  });

  it("rejects a mother from another farm", async () => {
    await seedAnimal("matriz-other-farm", "farm-other");

    await expect(
      prepareReproductionGesture({
        fazendaId: "farm-1",
        animalId: "matriz-other-farm",
        data: { tipo: "parto", numeroCrias: 1, crias: [{ localId: "fixture-calf", identificacao: "", sexo: "F" as const, resultado: "vivo" as const }] },
      }),
    ).rejects.toMatchObject({
      issues: [expect.objectContaining({ code: "REPRO_PARTO_MOTHER_FARM_MISMATCH" })],
    });
  });

  it("rejects a birth episode from another farm", async () => {
    await seedAnimal("matriz-episode-farm");
    await seedService({
      id: "service-other-farm",
      animalId: "matriz-episode-farm",
      fazendaId: "farm-other",
    });

    await expect(
      prepareReproductionGesture({
        fazendaId: "farm-1",
        animalId: "matriz-episode-farm",
        data: {
          tipo: "parto",
          numeroCrias: 1, crias: [{ localId: "fixture-calf", identificacao: "", sexo: "F" as const, resultado: "vivo" as const }],
          episodeEventoId: "service-other-farm",
        },
      }),
    ).rejects.toMatchObject({
      issues: [expect.objectContaining({ code: "REPRO_PARTO_EPISODE_FARM_MISMATCH" })],
    });
  });

  it("records abortion as fact and closes a current pregnancy without creating calf or agenda", async () => {
    await seedAnimal("matriz-aborto-prenha");
    await seedService({ id: "service-aborto-prenha", animalId: "matriz-aborto-prenha" });
    await registerReproductionGesture({
      fazendaId: "farm-1",
      animalId: "matriz-aborto-prenha",
      eventId: "diag-aborto-prenha",
      occurredAt: "2026-02-20T10:00:00.000Z",
      data: {
        tipo: "diagnostico",
        resultadoDiagnostico: "positivo",
        episodeEventoId: "service-aborto-prenha",
      },
    });
    const animalCount = await db.state_animais.count();

    const result = await registerReproductionGesture({
      fazendaId: "farm-1",
      animalId: "matriz-aborto-prenha",
      eventId: "aborto-prenha",
      occurredAt: "2026-04-10T10:00:00.000Z",
      data: { tipo: "aborto", observacoes: "Perda observada no manejo." },
    });

    expect(result.calfIds).toEqual([]);
    expect(result.projection).toMatchObject({
      status: "VAZIA",
      currentEpisodeId: null,
      dpp: null,
      lastLossDate: "2026-04-10",
      inconsistency: null,
    });
    expect(await db.event_eventos.get("service-aborto-prenha")).toBeDefined();
    expect(await db.event_eventos.get("diag-aborto-prenha")).toBeDefined();
    expect(await db.event_eventos.get("aborto-prenha")).toMatchObject({
      observacoes: "Perda observada no manejo.",
    });
    expect(
      (await db.event_eventos_reproducao.get("aborto-prenha"))?.payload,
    ).toMatchObject({ episode_evento_id: "service-aborto-prenha" });
    expect(await db.state_animais.count()).toBe(animalCount);
    expect(await db.state_agenda_itens.count()).toBe(0);
    const taxonomyFacts = (await db.state_animais.get("matriz-aborto-prenha"))
      ?.payload.taxonomy_facts;
    expect(taxonomyFacts).toMatchObject({ prenhez_confirmada: false });
    expect(taxonomyFacts).not.toHaveProperty("data_prevista_parto");
  });

  it("closes a SERVIDA episode and accepts loss without local antecedents", async () => {
    await seedAnimal("matriz-aborto-servida");
    await seedService({ id: "service-aborto-servida", animalId: "matriz-aborto-servida" });

    const served = await registerReproductionGesture({
      fazendaId: "farm-1",
      animalId: "matriz-aborto-servida",
      eventId: "aborto-servida",
      occurredAt: "2026-03-01T10:00:00.000Z",
      data: { tipo: "aborto" },
    });
    expect(served.projection).toMatchObject({
      status: "VAZIA",
      currentEpisodeId: null,
      inconsistency: null,
    });

    await seedAnimal("matriz-aborto-unlinked");
    const unlinked = await registerReproductionGesture({
      fazendaId: "farm-1",
      animalId: "matriz-aborto-unlinked",
      eventId: "aborto-unlinked",
      occurredAt: "2026-03-02T10:00:00.000Z",
      data: { tipo: "aborto" },
    });
    expect(unlinked.projection).toMatchObject({
      status: "VAZIA",
      currentEpisodeId: null,
      dpp: null,
      inconsistency: "ABORTO_WITHOUT_EPISODE",
    });
    expect(
      (await db.event_eventos_reproducao.get("aborto-unlinked"))?.payload,
    ).not.toHaveProperty("episode_evento_id");
  });

  it.each([
    ["another matrix", "service-aborto-other-animal", "matriz-aborto-owner", "farm-1"],
    ["another farm", "service-aborto-other-farm", "matriz-aborto-target", "farm-other"],
  ])("rejects abortion episode from %s", async (_label, serviceId, serviceAnimalId, serviceFarmId) => {
    await seedAnimal("matriz-aborto-target");
    await seedService({
      id: serviceId,
      animalId: serviceAnimalId,
      fazendaId: serviceFarmId,
    });

    await expect(
      prepareReproductionGesture({
        fazendaId: "farm-1",
        animalId: "matriz-aborto-target",
        data: { tipo: "aborto", episodeEventoId: serviceId },
      }),
    ).rejects.toBeInstanceOf(EventValidationError);
  });

  it("keeps a later pregnancy when recording loss for an older episode", async () => {
    await seedAnimal("matriz-aborto-old");
    await seedService({ id: "service-aborto-old", animalId: "matriz-aborto-old" });
    await seedService({
      id: "service-aborto-current",
      animalId: "matriz-aborto-old",
      tipo: "IA",
      occurredAt: "2026-02-01T10:00:00.000Z",
    });
    await registerReproductionGesture({
      fazendaId: "farm-1",
      animalId: "matriz-aborto-old",
      eventId: "diag-aborto-current",
      occurredAt: "2026-03-01T10:00:00.000Z",
      data: {
        tipo: "diagnostico",
        resultadoDiagnostico: "positivo",
        episodeEventoId: "service-aborto-current",
        dataPrevistaParto: "2026-11-10",
      },
    });

    const result = await registerReproductionGesture({
      fazendaId: "farm-1",
      animalId: "matriz-aborto-old",
      eventId: "aborto-old-episode",
      occurredAt: "2026-04-01T10:00:00.000Z",
      data: { tipo: "aborto", episodeEventoId: "service-aborto-old" },
    });

    expect(result.projection).toMatchObject({
      status: "PRENHA",
      currentEpisodeId: "service-aborto-current",
      dpp: "2026-11-10",
      lastLossDate: "2026-04-01",
      inconsistency: "EPISODE_NOT_CURRENT",
    });
    expect(
      (await db.state_animais.get("matriz-aborto-old"))?.payload.taxonomy_facts,
    ).toMatchObject({
      prenhez_confirmada: true,
      data_prevista_parto: "2026-11-10",
    });
  });

  it("retries abortion without duplicating fact, detail or queue and rejects divergent content", async () => {
    await seedAnimal("matriz-aborto-retry");
    const input = {
      fazendaId: "farm-1",
      animalId: "matriz-aborto-retry",
      eventId: "aborto-retry",
      occurredAt: "2026-04-01T10:00:00.000Z",
      data: { tipo: "aborto" as const, observacoes: "Perda confirmada." },
    };

    const first = await registerReproductionGesture(input);
    const counts = {
      events: await db.event_eventos.count(),
      details: await db.event_eventos_reproducao.count(),
      queue: await db.queue_ops.count(),
    };
    const second = await registerReproductionGesture(input);

    expect(second.txId).toBe(first.txId);
    expect(await db.event_eventos.count()).toBe(counts.events);
    expect(await db.event_eventos_reproducao.count()).toBe(counts.details);
    expect(await db.queue_ops.count()).toBe(counts.queue);

    await expect(
      registerReproductionGesture({
        ...input,
        data: { ...input.data, observacoes: "Conteudo divergente." },
      }),
    ).rejects.toMatchObject({
      issues: [expect.objectContaining({ code: "REPRO_OPERATION_IDENTITY_CONFLICT" })],
    });
  });

  it("rolls back abortion event, detail, cache and queue on intermediate failure", async () => {
    await seedAnimal("matriz-aborto-rollback");
    const failDetail = () => {
      throw new Error("forced abortion detail failure");
    };
    db.event_eventos_reproducao.hook("creating", failDetail);

    try {
      await expect(
        registerReproductionGesture({
          fazendaId: "farm-1",
          animalId: "matriz-aborto-rollback",
          eventId: "aborto-rollback",
          occurredAt: "2026-04-01T10:00:00.000Z",
          data: { tipo: "aborto" },
        }),
      ).rejects.toThrow("forced abortion detail failure");
    } finally {
      db.event_eventos_reproducao.hook("creating").unsubscribe(failDetail);
    }

    expect(await db.event_eventos.get("aborto-rollback")).toBeUndefined();
    expect(await db.event_eventos_reproducao.get("aborto-rollback")).toBeUndefined();
    expect(
      (await db.state_animais.get("matriz-aborto-rollback"))?.payload.taxonomy_facts,
    ).toBeUndefined();
    expect(await db.queue_ops.count()).toBe(0);
    expect(await db.queue_gestures.count()).toBe(0);
  });

  it("blocks registration when the local owner differs from the session", async () => {
    vi.mocked(supabase.auth.getSession).mockResolvedValue({
      data: { session: { user: { id: "user-b" } } } as never,
      error: null,
    });

    await expect(
      registerReproductionGesture({
        fazendaId: "farm-1",
        animalId: "animal-mismatch",
        eventId: "event-mismatch",
        data: { tipo: "aborto" },
      }),
    ).rejects.toMatchObject({
      decision: { status: "MISMATCH", ownerUserId: "user-a", currentUserId: "user-b" },
    });

    expect(await db.queue_ops.count()).toBe(0);
    expect(await db.queue_gestures.count()).toBe(0);
    expect(await db.event_eventos.count()).toBe(0);
    expect(await db.state_animais.count()).toBe(0);
  });
});
