import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Animal, AnimalLifeStageEnum } from "@/lib/offline/types";
import { DEFAULT_FARM_LIFECYCLE_CONFIG } from "@/lib/farms/lifecycleConfig";
import {
  buildAnimalLifecyclePayload,
  getPendingAnimalLifecycleTransitions,
  getAnimalLifeStageLabel,
  getPendingAnimalLifecycleKindLabel,
  inferAnimalLifeStage,
  resolveAnimalLifecycleSnapshot,
  summarizePendingAnimalLifecycleTransitions,
} from "../lifecycle";

function createAnimal(overrides: Partial<Animal>): Animal {
  const now = new Date().toISOString();
  return {
    id: "animal-1",
    fazenda_id: "farm-1",
    identificacao: "A-001",
    sexo: "M",
    status: "ativo",
    lote_id: null,
    data_nascimento: "2024-01-01",
    data_entrada: null,
    data_saida: null,
    pai_id: null,
    mae_id: null,
    nome: null,
    rfid: null,
    origem: null,
    raca: null,
    papel_macho: null,
    habilitado_monta: false,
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
    ...overrides,
  };
}

describe("animal lifecycle", () => {
  beforeEach(() => {
    // Keep fixed birth-date fixtures at the ages expected by these scenarios.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-04-04T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("classifies an unweaned calf as cria em aleitamento", () => {
    const recentDate = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    const animal = createAnimal({
      sexo: "F",
      data_nascimento: recentDate,
    });

    expect(inferAnimalLifeStage(animal)).toBe("cria_aleitamento");
  });

  it("suggests promotion to touro for an apt breeding male", () => {
    const animal = createAnimal({
      data_nascimento: "2023-01-01",
      payload: {
        lifecycle: {
          destino_produtivo: "reprodutor",
          modo_transicao: "manual",
          estagio_vida: "garrote",
        },
        male_profile: {
          status_reprodutivo: "apto",
        },
        weaning: {
          completed_at: "2023-09-01T12:00:00.000Z",
        },
      },
      papel_macho: "reprodutor",
      habilitado_monta: true,
    });

    const snapshot = resolveAnimalLifecycleSnapshot(
      animal,
      DEFAULT_FARM_LIFECYCLE_CONFIG,
    );

    expect(snapshot.currentStage).toBe("garrote");
    expect(snapshot.targetStage).toBe("touro");
    expect(snapshot.shouldSuggestTransition).toBe(true);
    expect(snapshot.canAutoApply).toBe(false);
  });

  it.each(["candidato", "suspenso"] as const)(
    "keeps an adult reproductive male as touro when status is %s",
    (status) => {
      const animal = createAnimal({
        data_nascimento: "2023-01-01",
        payload: {
          lifecycle: {
            destino_produtivo: "reprodutor",
            modo_transicao: "manual",
          },
          male_profile: { status_reprodutivo: status },
          weaning: { completed_at: "2023-09-01T12:00:00.000Z" },
        },
      });

      expect(inferAnimalLifeStage(animal)).toBe("touro");
    },
  );

  it("allows hybrid auto-apply for age-only transitions", () => {
    const animal = createAnimal({
      sexo: "F",
      data_nascimento: "2023-01-01",
      payload: {
        lifecycle: {
          modo_transicao: "hibrido",
          estagio_vida: "desmamado",
        },
        weaning: {
          completed_at: "2023-09-01T12:00:00.000Z",
        },
      },
    });

    const snapshot = resolveAnimalLifecycleSnapshot(animal);

    expect(snapshot.targetStage).toBe("vaca_adulta");
    expect(snapshot.canAutoApply).toBe(true);
  });

  it("writes lifecycle stage back into payload", () => {
    expect(
      buildAnimalLifecyclePayload(
        {},
        "novilha",
        "manual",
        "2026-04-04T12:00:00.000Z",
      ),
    ).toMatchObject({
      lifecycle: {
        estagio_vida: "novilha",
        estagio_source: "manual",
        estagio_recorded_at: "2026-04-04T12:00:00.000Z",
      },
    });

    expect(getAnimalLifeStageLabel("terminacao")).toBe("Terminacao");
    expect(getPendingAnimalLifecycleKindLabel("decisao_estrategica")).toBe(
      "Decisao estrategica",
    );
  });

  it("builds a sorted queue of pending lifecycle transitions", () => {
    const items = getPendingAnimalLifecycleTransitions([
      createAnimal({
        id: "a-2",
        identificacao: "Z-200",
        sexo: "F",
        data_nascimento: "2023-01-01",
        payload: {
          lifecycle: {
            modo_transicao: "hibrido",
            estagio_vida: "desmamado",
          },
          weaning: {
            completed_at: "2023-09-01T12:00:00.000Z",
          },
        },
      }),
      createAnimal({
        id: "a-1",
        identificacao: "A-100",
        data_nascimento: "2023-01-01",
        payload: {
          lifecycle: {
            destino_produtivo: "reprodutor",
            modo_transicao: "manual",
            estagio_vida: "garrote",
          },
          male_profile: {
            status_reprodutivo: "apto",
          },
          weaning: {
            completed_at: "2023-09-01T12:00:00.000Z",
          },
        },
        papel_macho: "reprodutor",
        habilitado_monta: true,
      }),
    ]);

    expect(items).toHaveLength(2);
    expect(items[0]?.identificacao).toBe("A-100");
    expect(items[0]?.queueKind).toBe("decisao_estrategica");
    expect(items[1]?.queueKind).toBe("marco_biologico");
    expect(items[1]?.canAutoApply).toBe(true);

    expect(summarizePendingAnimalLifecycleTransitions(items)).toEqual({
      total: 2,
      strategic: 1,
      biological: 1,
      manual: 1,
      autoApply: 1,
    });
  });

  it("does not suggest same-stage no-op transitions", () => {
    // Vaca adulta -> Vaca adulta
    const vaca = createAnimal({
      sexo: "F",
      data_nascimento: "2015-01-01",
      payload: {
        lifecycle: {
          estagio_vida: "vaca_adulta",
        },
      },
    });
    const snapshotVaca = resolveAnimalLifecycleSnapshot(vaca);
    expect(snapshotVaca.shouldSuggestTransition).toBe(false);

    // Boi adulto -> Boi adulto
    const boi = createAnimal({
      sexo: "M",
      data_nascimento: "2015-01-01",
      payload: {
        lifecycle: {
          estagio_vida: "boi_adulto",
        },
      },
    });
    const snapshotBoi = resolveAnimalLifecycleSnapshot(boi);
    expect(snapshotBoi.shouldSuggestTransition).toBe(false);

    // Labels/cases equivalentes (com capitalização/acentuação diferente)
    const garrote = createAnimal({
      sexo: "M",
      data_nascimento: "2023-01-01",
      payload: {
        lifecycle: {
          estagio_vida: "Garrote" as AnimalLifeStageEnum,
        },
      },
    });
    const snapshotGarrote = resolveAnimalLifecycleSnapshot(garrote);
    expect(snapshotGarrote.shouldSuggestTransition).toBe(false);
  });

  it("does not suggest transitions when initial stage is unknown or missing from inferring context", () => {
    const animalSemData = createAnimal({
      sexo: "F",
      data_nascimento: null,
      payload: {},
    });
    const snapshot = resolveAnimalLifecycleSnapshot(animalSemData);
    expect(snapshot.shouldSuggestTransition).toBe(false);
    expect(inferAnimalLifeStage(animalSemData)).not.toBe("cria_neonatal");
  });

  it("does not auto-apply a speculative stage when stored stage exists without evidence", () => {
    const animalSemEvidencia = createAnimal({
      data_nascimento: null,
      payload: {
        lifecycle: {
          estagio_vida: "desmamado",
          modo_transicao: "automatico",
        },
      },
    });

    const snapshot = resolveAnimalLifecycleSnapshot(animalSemEvidencia);
    expect(snapshot.shouldSuggestTransition).toBe(false);
    expect(snapshot.canAutoApply).toBe(false);
  });

  it("does not infer by weight when age is the configured basis", () => {
    const animal = createAnimal({
      sexo: "F",
      data_nascimento: null,
      payload: {
        metrics: { last_weight_kg: 80 },
        lifecycle: {
          estagio_vida: "vaca_adulta",
          modo_transicao: "automatico",
        },
      },
    });

    const snapshot = resolveAnimalLifecycleSnapshot(animal, {
      ...DEFAULT_FARM_LIFECYCLE_CONFIG,
      stage_classification_basis: "idade",
    });

    expect(snapshot.currentStage).toBe("vaca_adulta");
    expect(snapshot.targetStage).toBe("vaca_adulta");
    expect(snapshot.shouldSuggestTransition).toBe(false);
    expect(snapshot.canAutoApply).toBe(false);
  });

  it.each([
    { mode: "hibrido", autoApply: false },
    { mode: "automatico", autoApply: true },
    { mode: "manual", autoApply: false },
  ] as const)("respects $mode mode for a weight-based transition", ({ mode, autoApply }) => {
    const animal = createAnimal({
      sexo: "F",
      data_nascimento: null,
      payload: {
        metrics: { last_weight_kg: 310 },
        lifecycle: { estagio_vida: "novilha", modo_transicao: mode },
      },
    });

    const snapshot = resolveAnimalLifecycleSnapshot(animal, {
      ...DEFAULT_FARM_LIFECYCLE_CONFIG,
      stage_classification_basis: "peso",
    });

    expect(snapshot.targetStage).toBe("vaca_adulta");
    expect(snapshot.shouldSuggestTransition).toBe(true);
    expect(snapshot.canAutoApply).toBe(autoApply);
    expect(snapshot.targetStageReason).toContain("310 kg");
  });

  it("explains an age-based suggestion without claiming a weaning event", () => {
    const animal = createAnimal({
      sexo: "M",
      data_nascimento: "2025-08-10",
      payload: { lifecycle: { estagio_vida: "cria_aleitamento" } },
    });

    const snapshot = resolveAnimalLifecycleSnapshot(animal);

    expect(snapshot.targetStage).toBe("desmamado");
    expect(snapshot.shouldSuggestTransition).toBe(true);
    expect(snapshot.targetStageReason).toContain("210 dias");
  });

  it("does not describe an age-based novilha suggestion as a recorded weaning", () => {
    const animal = createAnimal({ sexo: "F", data_nascimento: "2025-08-10", payload: { lifecycle: { estagio_vida: "cria_aleitamento" } } });
    const snapshot = resolveAnimalLifecycleSnapshot(animal);
    expect(snapshot.targetStage).toBe("novilha");
    expect(snapshot.targetStageReason).not.toMatch(/desmamad|desmame/i);
  });

  it("requires confirmation in hybrid mode when weaning precedes the age threshold", () => {
    const animal = createAnimal({
      sexo: "F",
      data_nascimento: "2026-01-01",
      payload: {
        lifecycle: { estagio_vida: "cria_aleitamento", modo_transicao: "hibrido" },
        weaning: { completed_at: "2026-04-01T12:00:00.000Z" },
      },
    });

    const snapshot = resolveAnimalLifecycleSnapshot(animal);

    expect(snapshot.targetStage).toBe("novilha");
    expect(snapshot.shouldSuggestTransition).toBe(true);
    expect(snapshot.canAutoApply).toBe(false);
  });

  it("recognizes the age-based neonatal stage even on a farm that classifies by weight", () => {
    const animal = createAnimal({
      sexo: "F",
      data_nascimento: "2026-04-01",
      payload: {
        metrics: { last_weight_kg: 40 },
        lifecycle: { estagio_vida: "cria_aleitamento", modo_transicao: "hibrido" },
      },
    });

    const snapshot = resolveAnimalLifecycleSnapshot(animal, {
      ...DEFAULT_FARM_LIFECYCLE_CONFIG,
      stage_classification_basis: "peso",
    });

    expect(snapshot.targetStage).toBe("cria_neonatal");
    expect(snapshot.canAutoApply).toBe(true);
  });

  it("preserves real transitions (Bezerra -> Novilha)", () => {
    const animal = createAnimal({
      sexo: "F",
      data_nascimento: "2024-05-01",
      payload: {
        lifecycle: {
          estagio_vida: "cria_aleitamento",
        },
      },
    });
    const snapshot = resolveAnimalLifecycleSnapshot(animal);
    expect(snapshot.shouldSuggestTransition).toBe(true);
    expect(snapshot.targetStage).toBe("novilha");
  });

  it("manages dedupKey logic properly", () => {
    const animals = [
      // Transição real
      createAnimal({
        id: "real-1",
        identificacao: "REAL-01",
        sexo: "F",
        data_nascimento: "2023-01-01",
        payload: {
          lifecycle: {
            estagio_vida: "desmamado",
          },
        },
      }),
      // Criação/Importação baseline
      createAnimal({
        id: "imported-1",
        identificacao: "IMP-01",
        sexo: "F",
        data_nascimento: "2023-01-01",
        payload: {
          import_source: "import.csv",
        },
      }),
    ];

    const transitions = getPendingAnimalLifecycleTransitions(animals);
    expect(transitions).toHaveLength(1);
    expect(transitions[0]?.animalId).toBe("real-1");
    expect(transitions[0]?.dedupKey).toBe(
      "stage_transition:real-1:desmamado:vaca_adulta",
    );
  });
});
