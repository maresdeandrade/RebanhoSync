/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/lib/offline/ops", () => ({
  createGesture: vi.fn(async () => "tx-bulk-lote"),
}));
const auth = vi.hoisted(() => ({ farm: "10000000-0000-4000-8000-000000000001" }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ activeFarmId: auth.farm }) }));

vi.mock("@/lib/sanitario/compliance/regulatoryReadModel", () => ({
  loadRegulatorySurfaceSource: vi.fn(async () => null),
  buildRegulatoryOperationalReadModel: vi.fn(() => ({
    flows: { movementInternal: { blockers: [] } },
  })),
}));

vi.mock("@/utils/toast", () => ({
  showSuccess: vi.fn(),
  showError: vi.fn(),
}));

import { db } from "@/lib/offline/db";
import { createGesture } from "@/lib/offline/ops";
import type { Animal, Lote, OperationInput, SanitarioCaso } from "@/lib/offline/types";
import { showError, showSuccess } from "@/utils/toast";
import { AdicionarAnimaisLote } from "../AdicionarAnimaisLote";

const farmId = "10000000-0000-4000-8000-000000000001";
const targetLotId = "20000000-0000-4000-8000-000000000001";
const sourceLotId = "20000000-0000-4000-8000-000000000002";
const lote = { id: targetLotId, fazenda_id: farmId, nome: "Lote Destino" };

function buildAnimal(index: number): Animal {
  const timestamp = "2026-08-23T12:00:00.000Z";
  return {
    id: `animal-${index}`,
    fazenda_id: farmId,
    identificacao: `BOV-${String(index).padStart(2, "0")}`,
    sexo: index % 2 === 0 ? "F" : "M",
    status: "ativo",
    especie: "bovino",
    lote_id: sourceLotId,
    data_nascimento: "2024-01-01",
    data_entrada: "2024-01-01",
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
    client_id: "client-test",
    client_op_id: `seed-op-${index}`,
    client_tx_id: `seed-tx-${index}`,
    client_recorded_at: timestamp,
    server_received_at: timestamp,
    created_at: timestamp,
    updated_at: timestamp,
    deleted_at: null,
  };
}

async function seedAnimals(count: number) {
  await db.state_animais.bulkPut(
    Array.from({ length: count }, (_, index) => buildAnimal(index + 1)),
  );
}

async function selectAllVisibleAnimals(user: ReturnType<typeof userEvent.setup>) {
  const checkboxes = await screen.findAllByRole("checkbox");
  for (const checkbox of checkboxes) {
    await user.click(checkbox);
  }
}

function capturedOperations(): OperationInput[] {
  const call = vi.mocked(createGesture).mock.calls[0];
  if (!call) throw new Error("createGesture was not called");
  return call[1];
}

function expectMovementComposition(ops: OperationInput[], count: number) {
  expect(ops).toHaveLength(count);
  expect(ops.every((op) => op.table === "movement_v1" && op.record.movement_mode === "operational")).toBe(true);
  expect(new Set(ops.map(op => op.record.subject_id)).size).toBe(count);
  expect(ops.every(op => op.record.to_lote_id === targetLotId)).toBe(true);
}

describe("AdicionarAnimaisLote bulk feedback", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    auth.farm = farmId;
    await db.state_animais.clear();
    await db.state_sanitario_casos.clear();
    await db.state_lotes.put({ ...lote, status: "ativo", deleted_at: null } as Lote);
  });

  afterEach(async () => {
    cleanup();
    await db.state_animais.clear();
    await db.state_sanitario_casos.clear();
    await db.state_lotes.delete(targetLotId);
  });

  it("apresenta carregamento antes da lista e identifica a região rolável", async () => {
    await seedAnimals(12);
    render(<AdicionarAnimaisLote lote={lote} open onOpenChange={vi.fn()} onSuccess={vi.fn()} />);
    expect(screen.getByText("Carregando animais...")).toBeTruthy();
    expect(screen.queryByText("Nenhum animal disponivel fora deste lote.")).toBeNull();
    expect(await screen.findByText("BOV-12")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Animais disponíveis" }).getAttribute("tabindex")).toBe("0");
    expect(screen.getByText("Role a lista para ver mais animais.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Adicionar 0" })).toBeTruthy();
  });

  it("limpa a seleção e a lista da fazenda anterior ao trocar de destino", async () => {
    await seedAnimals(1);
    await db.state_animais.put({ ...buildAnimal(2), fazenda_id: "farm-B", lote_id: null });
    const user = userEvent.setup();
    const view = (destination: typeof lote) => <AdicionarAnimaisLote lote={destination} open onOpenChange={vi.fn()} onSuccess={vi.fn()} />;
    const { rerender } = render(view(lote));
    await screen.findByText("BOV-01");
    await user.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("button", { name: "Adicionar 1" })).toBeTruthy();
    auth.farm = "farm-B";
    rerender(view({ id: "lot-B", fazenda_id: "farm-B", nome: "Lote B" }));
    expect(screen.queryByText("BOV-01")).toBeNull();
    expect(screen.getByRole("button", { name: "Adicionar 0" })).toBeTruthy();
    expect(await screen.findByText("BOV-02")).toBeTruthy();
  });

  it("exclui da seleção animais mortos, vendidos e retirados", async () => {
    const statuses = ["morto", "vendido", "retirado"] as const;
    await db.state_animais.bulkPut(statuses.map((status, index) => ({
      ...buildAnimal(index + 1), status,
    })));
    await db.state_animais.put(buildAnimal(4));
    render(<AdicionarAnimaisLote lote={lote} open onOpenChange={vi.fn()} onSuccess={vi.fn()} />);
    expect(await screen.findByText("BOV-04")).toBeTruthy();
    expect(screen.queryByText("BOV-01")).toBeNull();
    expect(screen.queryByText("BOV-02")).toBeNull();
    expect(screen.queryByText("BOV-03")).toBeNull();
    expect(createGesture).not.toHaveBeenCalled();
  });

  it("revalida status atualizado após seleção e informa os ignorados", async () => {
    await seedAnimals(3);
    const user = userEvent.setup();
    render(<AdicionarAnimaisLote lote={lote} open onOpenChange={vi.fn()} onSuccess={vi.fn()} />);
    await selectAllVisibleAnimals(user);
    await act(async () => { await db.state_animais.update("animal-2", { status: "morto" }); });
    await user.click(screen.getByRole("button", { name: "Adicionar 3" }));
    await waitFor(() => expect(createGesture).toHaveBeenCalledTimes(1));
    expectMovementComposition(capturedOperations(), 2);
    expect(capturedOperations().map(op => op.record.subject_id)).not.toContain("animal-2");
    expect(showSuccess).toHaveBeenCalledWith(expect.stringContaining("1 animal(is) não elegível(is)"));
  });

  it("não envia se o destino tornou-se inativo após a seleção", async () => {
    await seedAnimals(1);
    const user = userEvent.setup();
    render(<AdicionarAnimaisLote lote={lote} open onOpenChange={vi.fn()} onSuccess={vi.fn()} />);
    await selectAllVisibleAnimals(user);
    await act(async () => { await db.state_lotes.update(targetLotId, { status: "inativo" }); });
    await user.click(screen.getByRole("button", { name: "Adicionar 1" }));
    await waitFor(() => expect(showError).toHaveBeenCalledWith("Lote de destino indisponível ou inativo."));
    expect(createGesture).not.toHaveBeenCalled();
  });

  it("exclui animais de outra fazenda e não envia após troca de fazenda", async () => {
    await seedAnimals(1);
    await db.state_animais.put({ ...buildAnimal(2), fazenda_id: "outra-fazenda" });
    const user = userEvent.setup();
    const view = () => <AdicionarAnimaisLote lote={lote} open onOpenChange={vi.fn()} onSuccess={vi.fn()} />;
    const { rerender } = render(view());
    await screen.findByText("BOV-01");
    expect(screen.queryByText("BOV-02")).toBeNull();
    await selectAllVisibleAnimals(user);
    auth.farm = "outra-fazenda";
    rerender(view());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(createGesture).not.toHaveBeenCalled();
  });

  it("rejeita destino de outra fazenda mesmo que esteja ativo", async () => {
    await seedAnimals(1);
    const user = userEvent.setup();
    render(<AdicionarAnimaisLote lote={lote} open onOpenChange={vi.fn()} onSuccess={vi.fn()} />);
    await selectAllVisibleAnimals(user);
    await act(async () => { await db.state_lotes.update(targetLotId, { fazenda_id: "outra-fazenda" }); });
    await user.click(screen.getByRole("button", { name: "Adicionar 1" }));
    await waitFor(() => expect(showError).toHaveBeenCalledWith("Lote de destino indisponível ou inativo."));
    expect(createGesture).not.toHaveBeenCalled();
  });

  it("rejeita destino excluído após a seleção", async () => {
    await seedAnimals(1);
    const user = userEvent.setup();
    render(<AdicionarAnimaisLote lote={lote} open onOpenChange={vi.fn()} onSuccess={vi.fn()} />);
    await selectAllVisibleAnimals(user);
    await act(async () => { await db.state_lotes.update(targetLotId, { deleted_at: "2026-01-01T00:00:00Z" }); });
    await user.click(screen.getByRole("button", { name: "Adicionar 1" }));
    await waitFor(() => expect(showError).toHaveBeenCalledWith("Lote de destino indisponível ou inativo."));
    expect(createGesture).not.toHaveBeenCalled();
  });

  it("orienta nova tentativa quando o snapshot muda antes da gravação", async () => {
    await seedAnimals(1);
    vi.mocked(createGesture).mockRejectedValueOnce(new Error("MOVEMENT_LOCAL_SNAPSHOT_CHANGED_RESUBMIT"));
    const user = userEvent.setup();
    render(<AdicionarAnimaisLote lote={lote} open onOpenChange={vi.fn()} onSuccess={vi.fn()} />);
    await selectAllVisibleAnimals(user);
    await user.click(screen.getByRole("button", { name: "Adicionar 1" }));
    await waitFor(() => expect(showError).toHaveBeenCalledWith("A elegibilidade mudou. Revise a seleção e tente novamente."));
    expect(showSuccess).not.toHaveBeenCalled();
  });

  it("reports all 10 animals when every selected animal remains eligible", async () => {
    await seedAnimals(10);
    const user = userEvent.setup();
    render(
      <AdicionarAnimaisLote
        lote={lote}
        open
        onOpenChange={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    await selectAllVisibleAnimals(user);
    await user.click(screen.getByRole("button", { name: "Adicionar 10" }));

    await waitFor(() => expect(createGesture).toHaveBeenCalledTimes(1));
    expectMovementComposition(capturedOperations(), 10);
    expect(showSuccess).toHaveBeenCalledWith(
      "Movimentação de 10 animal(is) para Lote Destino registrada localmente; aguardando confirmação do servidor.",
    );
  });

  it("registers an occurred movement with a stale animal projection and an open blocking case", async () => {
    await seedAnimals(1);
    await db.state_sanitario_casos.put({ id: "synthetic-blocking-case", fazenda_id: farmId, animal_id: "animal-1",
      status: "aberto", closed_at: null, deleted_at: null, movement_blocked: true, disease_name: "Caso aberto local" } as SanitarioCaso);
    const user = userEvent.setup();
    render(<AdicionarAnimaisLote lote={lote} open onOpenChange={vi.fn()} onSuccess={vi.fn()} />);
    await screen.findByText("Caso aberto local", { exact: false });
    await selectAllVisibleAnimals(user);
    await user.click(screen.getByRole("button", { name: "Adicionar 1" }));
    await waitFor(() => expect(createGesture).toHaveBeenCalledTimes(1));
    expectMovementComposition(capturedOperations(), 1);
    expect(await db.state_sanitario_casos.get("synthetic-blocking-case")).toMatchObject({ status: "aberto", movement_blocked: true });
    expect((await db.state_animais.get("animal-1"))?.payload).toEqual({});
    expect(showError).not.toHaveBeenCalled();
  });

  it("reports 8 and only enqueues 8 when two of 10 selected animals become ineligible", async () => {
    await seedAnimals(10);
    const user = userEvent.setup();
    render(
      <AdicionarAnimaisLote
        lote={lote}
        open
        onOpenChange={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    await selectAllVisibleAnimals(user);
    await act(async () => {
      await db.state_animais.delete("animal-9");
      await db.state_animais.update("animal-10", { lote_id: targetLotId });
    });
    await waitFor(() => expect(screen.getAllByRole("checkbox")).toHaveLength(8));
    await user.click(screen.getByRole("button", { name: "Adicionar 10" }));

    await waitFor(() => expect(createGesture).toHaveBeenCalledTimes(1));
    const ops = capturedOperations();
    expectMovementComposition(ops, 8);
    const processedIds = ops
      .filter((op) => op.table === "movement_v1")
      .map((op) => op.record.subject_id);
    expect(processedIds).not.toContain("animal-9");
    expect(processedIds).not.toContain("animal-10");
    expect(showSuccess).toHaveBeenCalledWith(
      "Movimentação de 8 animal(is) para Lote Destino registrada localmente; aguardando confirmação do servidor. 2 animal(is) não elegível(is) não foram incluídos.",
    );
  });

  it("does not enqueue or show success when none of 5 selected animals remain eligible", async () => {
    await seedAnimals(5);
    const user = userEvent.setup();
    render(
      <AdicionarAnimaisLote
        lote={lote}
        open
        onOpenChange={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    await selectAllVisibleAnimals(user);
    await act(async () => {
      await db.state_animais.toCollection().modify({ lote_id: targetLotId });
    });
    await waitFor(() =>
      expect(screen.queryAllByRole("checkbox")).toHaveLength(0),
    );
    await user.click(screen.getByRole("button", { name: "Adicionar 5" }));

    await waitFor(() =>
      expect(showError).toHaveBeenCalledWith(
        "Nenhum animal elegivel para movimentacao.",
      ),
    );
    expect(createGesture).not.toHaveBeenCalled();
    expect(showSuccess).not.toHaveBeenCalled();
  });
});
