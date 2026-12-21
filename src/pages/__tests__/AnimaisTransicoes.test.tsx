/** @vitest-environment jsdom */
import "@testing-library/jest-dom";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLiveQuery } from "dexie-react-hooks";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";

import { useAuth } from "@/hooks/useAuth";
import { DEFAULT_FARM_LIFECYCLE_CONFIG } from "@/lib/farms/lifecycleConfig";
import { createGesture } from "@/lib/offline/ops";
import AnimaisTransicoes from "@/pages/AnimaisTransicoes";

vi.mock("@/hooks/useAuth", () => ({ useAuth: vi.fn() }));
vi.mock("dexie-react-hooks", () => ({ useLiveQuery: vi.fn() }));
vi.mock("@/lib/offline/ops", () => ({ createGesture: vi.fn() }));

it("preserva destino histórico do desmame ao confirmar uma transição de estágio", async () => {
  const weaning = { completed_at: "2022-10-01T15:00:00Z", destination_lote_id: "lote-recria" };
  vi.mocked(useAuth).mockReturnValue({
    activeFarmId: "fazenda-1",
    farmLifecycleConfig: DEFAULT_FARM_LIFECYCLE_CONFIG,
  } as ReturnType<typeof useAuth>);
  vi.mocked(useLiveQuery).mockImplementation((query) => {
    if (query.toString().includes("state_animais")) return [{
      id: "animal-1",
      fazenda_id: "fazenda-1",
      identificacao: "Matriz J14",
      sexo: "F",
      status: "ativo",
      data_nascimento: "2022-02-01",
      lote_id: "lote-matrizes",
      payload: { lifecycle: { estagio_vida: "novilha", modo_transicao: "manual" }, weaning },
    }];
    if (query.toString().includes("state_lotes")) return [{ id: "lote-matrizes", nome: "Matrizes" }];
    return undefined;
  });
  vi.mocked(createGesture).mockResolvedValue("stage-transition");
  const user = userEvent.setup();

  render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><AnimaisTransicoes /></MemoryRouter>);
  await user.click(screen.getByRole("checkbox", { name: "Selecionar Matriz J14" }));
  await user.click(screen.getByRole("button", { name: "Confirmar selecionados (1)" }));

  expect(createGesture).toHaveBeenCalledWith("fazenda-1", [{
    table: "animais",
    action: "UPDATE",
    record: {
      id: "animal-1",
      payload: expect.objectContaining({
        lifecycle: expect.objectContaining({ estagio_vida: "vaca_adulta" }),
        weaning,
      }),
      papel_macho: null,
      habilitado_monta: false,
      updated_at: expect.any(String),
    },
  }]);
});
