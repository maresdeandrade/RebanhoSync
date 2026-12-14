import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/supabase", () => ({ supabase: {} }));
import { buildPostPartumOps } from "../postPartum";

describe("buildPostPartumOps", () => {
  it("builds animal updates and neonatal weighing ops", () => {
    const result = buildPostPartumOps({
      fazendaId: "farm-1",
      mother: {
        id: "matriz-1",
        identificacao: "MAT-001",
      },
      calves: [
        {
          id: "cria-1",
          identificacao: "TEMP-1",
          nome: null,
          lote_id: "lote-matriz",
          pai_id: "touro-1",
          payload: {
            generated_from: "evento_parto",
            birth_event_id: "evento-1",
          },
        },
        {
          id: "cria-2",
          identificacao: "TEMP-2",
          nome: "Origem",
          lote_id: "lote-matriz",
          pai_id: null,
          payload: {
            generated_from: "evento_parto",
            birth_event_id: "evento-1",
            neonatal_setup: {
              started_at: "2026-04-01T10:00:00.000Z",
              completed_at: "2026-04-01T11:00:00.000Z",
            },
          },
        },
      ],
      drafts: [
        {
          calfId: "cria-1",
          identificacao: "BZ-001",
          nome: "Aurora",
          loteId: "bezerreiro",
          pesoKg: "32,5",
          curaUmbigo: true,
        },
        {
          calfId: "cria-2",
          identificacao: "BZ-002",
          nome: "",
          loteId: "lote-matriz",
          pesoKg: "",
          curaUmbigo: false,
        },
      ],
      occurredAt: "2026-04-01T12:00:00.000Z",
      birthEventId: "evento-1",
    });

    expect(result.weighedCount).toBe(1);
    expect(result.umbigoCount).toBe(0);
    expect(result.agendaCount).toBe(14);
    expect(result.ops).toHaveLength(11);
    expect(result.ops.filter(op => op.table === "movement_v1")).toEqual([
      expect.objectContaining({ record: expect.objectContaining({ subject_id: "cria-1", to_lote_id: "bezerreiro", movement_mode: "operational" }) }),
    ]);
    expect(result.ops.filter(op => op.table === "animais" && op.action === "UPDATE")
      .every(op => !Object.hasOwn(op.record, "lote_id"))).toBe(true);

    const firstAnimalUpdate = result.ops.find(
      (op) => op.table === "animais" && op.action === "UPDATE" && op.record.id === "cria-1",
    );
    expect(firstAnimalUpdate).toMatchObject({
      table: "animais",
      action: "UPDATE",
      record: {
        id: "cria-1",
        identificacao: "BZ-001",
        nome: "Aurora",
      },
    });
    expect(firstAnimalUpdate?.record.payload.neonatal_setup).toMatchObject({
      completed_at: "2026-04-01T12:00:00.000Z",
      birth_event_id: "evento-1",
      mother_id: "matriz-1",
      father_id: "touro-1",
      initial_lote_id: "bezerreiro",
      initial_weight_kg: 32.5,
    });

    expect(
      result.ops.some(
        (op) =>
          op.table === "eventos" &&
          op.action === "INSERT" &&
          op.record.dominio === "pesagem" &&
          op.record.animal_id === "cria-1" &&
          op.record.lote_id === "bezerreiro",
      ),
    ).toBe(true);
    expect(
      result.ops.some(
        (op) =>
          op.table === "eventos_pesagem" &&
          op.action === "INSERT" &&
          op.record.peso_kg === 32.5,
      ),
    ).toBe(true);
    expect(
      result.ops.some(
        (op) =>
          op.table === "eventos" &&
          op.action === "INSERT" &&
          op.record.dominio === "sanitario" &&
          op.record.animal_id === "cria-1",
      ),
    ).toBe(false);
    expect(
      result.ops.some(
        (op) =>
          op.table === "eventos_sanitario" &&
          op.action === "INSERT" &&
          op.record.produto === "Cura de umbigo" &&
          op.record.tipo === "medicamento",
      ),
    ).toBe(false);

    const secondAnimalUpdate = result.ops.findLast(
      (op) => op.table === "animais" && op.record.id === "cria-2",
    );

    expect(secondAnimalUpdate).toMatchObject({
      table: "animais",
      action: "UPDATE",
      record: {
        id: "cria-2",
        identificacao: "BZ-002",
        nome: null,
      },
    });
    expect(secondAnimalUpdate?.record.payload.neonatal_setup).toMatchObject({
      started_at: "2026-04-01T10:00:00.000Z",
      completed_at: "2026-04-01T11:00:00.000Z",
    });

    const agendaOps = result.ops.filter((op) => op.table === "agenda_itens");
    expect(agendaOps).toHaveLength(6);
    expect(result.sanitarioAgendaV2).toHaveLength(8);
    expect(agendaOps[0]?.record).toMatchObject({
      animal_id: "cria-1",
      status: "agendado",
      source_kind: "automatico",
    });
    expect(
      agendaOps
        .map((op) => op.record.dedup_key)
        .filter((dedupKey) => String(dedupKey).includes(":cura_umbigo")),
    ).toHaveLength(0);
    expect(
      agendaOps.map((op) => op.record.dedup_key),
    ).not.toContain("calf_journey:cria-1:cura_umbigo:d0:manha");
  });

  it("does not close any legacy intention from the chart cure checkbox", () => {
    const result = buildPostPartumOps({
      fazendaId: "farm-1",
      mother: {
        id: "matriz-1",
        identificacao: "MAT-001",
      },
      calves: [
        {
          id: "cria-1",
          identificacao: "TEMP-1",
          nome: null,
          lote_id: "lote-matriz",
          pai_id: null,
          payload: {
            generated_from: "evento_parto",
            birth_event_id: "evento-1",
          },
        },
      ],
      drafts: [
        {
          calfId: "cria-1",
          identificacao: "BZ-001",
          nome: "",
          loteId: "lote-matriz",
          pesoKg: "",
          curaUmbigo: true,
        },
      ],
      occurredAt: "2026-04-03T16:00:00.000Z",
      birthEventId: "evento-1",
      existingAgendaItems: [
        {
          id: "umbigo-1",
          animal_id: "cria-1",
          status: "agendado",
          dedup_key: "calf_journey:cria-1:cura_umbigo:d0:manha",
          deleted_at: null,
          tipo: "cura_umbigo",
          payload: { milestone_key: "cura_umbigo" },
          source_ref: null,
        },
        {
          id: "umbigo-2",
          animal_id: "cria-1",
          status: "agendado",
          dedup_key: "calf_journey:cria-1:cura_umbigo:d2:tarde",
          deleted_at: null,
          tipo: "cura_umbigo",
          payload: { milestone_key: "cura_umbigo" },
          source_ref: null,
        },
      ],
    });

    const umbigoCompletionOps = result.ops.filter(
      (op) =>
        op.table === "agenda_itens" &&
        op.action === "UPDATE" &&
        ["umbigo-1", "umbigo-2"].includes(String(op.record.id)),
    );

    expect(umbigoCompletionOps).toHaveLength(0);
    expect(result.ops.some(op => op.table === "eventos_sanitario")).toBe(false);
  });
});
