/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import "@testing-library/jest-dom";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ activeFarmId: "farm-1" }) }));
vi.mock("@/lib/offline/ops", () => ({ createGesture: vi.fn(async () => "tx") }));
import { db } from "@/lib/offline/db";
import { createGesture } from "@/lib/offline/ops";
import PastoEditar from "@/pages/PastoEditar";

async function abrirSegundoPasto() {
  const router = createMemoryRouter([{ path: "/pastos/:id/editar", element: <PastoEditar /> }, { path: "/pastos/:id", element: <div>Detalhe</div> }], { initialEntries: ["/pastos/primeiro/editar"] });
  render(<RouterProvider router={router} />);
  await screen.findByDisplayValue("PRIMEIRO-EXCLUSIVO");
  await act(async () => { await router.navigate("/pastos/segundo/editar"); });
  await screen.findByDisplayValue("Pasto segundo");
  return router;
}

describe("PastoEditar navegação entre registros", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await db.state_pastos.bulkPut([
      { id: "primeiro", fazenda_id: "farm-1", nome: "Pasto primeiro", area_ha: 10, tipo_pasto: "nativo", observacoes: "Observação primeiro", infraestrutura: { cochos: { quantidade: 7, tipo: "PRIMEIRO-EXCLUSIVO", estado: "bom" }, bebedouros: { quantidade: 3, tipo: "privado", estado: "bom" }, saleiros: { quantidade: 2, tipo: "privado", estado: "bom" }, cerca: { tipo: "privado", estado: "bom", comprimento_metros: 100 } } },
      { id: "segundo", fazenda_id: "farm-1", nome: "Pasto segundo", area_ha: 20, tipo_pasto: "cultivado", observacoes: null, infraestrutura: null },
    ] as never[]);
  });
  afterEach(() => cleanup());

  it("não apresenta infraestrutura ou campos cadastrais do pasto anterior", async () => {
    await abrirSegundoPasto();
    expect(screen.queryByDisplayValue("PRIMEIRO-EXCLUSIVO")).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue("Observação primeiro")).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Observacoes/i)).toHaveValue("");
    expect(screen.getByLabelText(/Capacidade \(UA\)/i)).toHaveValue(null);
    expect(screen.getByLabelText(/Area \(ha\)/i)).toHaveValue(20);
    const cochos = screen.getByText("Cochos").parentElement!.parentElement!;
    expect(within(cochos).getAllByRole("spinbutton")[0]).toHaveValue(0);
  });

  it("reinicializa infraestrutura também quando o campo está ausente", async () => {
    await db.state_pastos.update("segundo", { infraestrutura: undefined });
    await abrirSegundoPasto();
    expect(screen.queryByDisplayValue("PRIMEIRO-EXCLUSIVO")).not.toBeInTheDocument();
    const cochos = screen.getByText("Cochos").parentElement!.parentElement!;
    expect(within(cochos).getAllByRole("spinbutton")[0]).toHaveValue(0);
  });

  it("não inclui infraestrutura residual ao editar o segundo pasto", async () => {
    await abrirSegundoPasto();
    const cochos = screen.getByText("Cochos").parentElement!.parentElement!;
    fireEvent.change(within(cochos).getAllByRole("spinbutton")[0], { target: { value: "1" } });
    fireEvent.click(screen.getAllByRole("button", { name: /Salvar alteracoes/i })[0]);
    await waitFor(() => expect(createGesture).toHaveBeenCalled());
    const record = vi.mocked(createGesture).mock.calls[0][1][0].record;
    expect(record.id).toBe("segundo");
    expect(record.infraestrutura.cochos).toMatchObject({ quantidade: 1, tipo: "" });
    expect(JSON.stringify(record.infraestrutura)).not.toContain("privado");
    expect(JSON.stringify(record.infraestrutura)).not.toContain("PRIMEIRO-EXCLUSIVO");
  });
});
