/** @vitest-environment jsdom */
import "@testing-library/jest-dom";
import "fake-indexeddb/auto";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { useLiveQuery } from "dexie-react-hooks";
import { useAuth } from "@/hooks/useAuth";
import { createGesture } from "@/lib/offline/ops";
import { showSuccess } from "@/utils/toast";
import PastosImportar from "@/pages/PastosImportar";

vi.mock("@/hooks/useAuth");
vi.mock("@/lib/import/importOwnership", () => ({ beginImportOwnership: async () => ({ userId: "test-owner", assertSync: () => {}, assertCurrent: async () => {}, assertTransactionOwner: async () => {}, close: () => {} }) }));
vi.mock("@/components/import/ImportHistory", () => ({ ImportHistory: () => null }));
vi.mock("dexie-react-hooks", () => ({
  useLiveQuery: vi.fn(),
}));
vi.mock("@/lib/offline/ops", () => ({
  createGesture: vi.fn(),
}));
vi.mock("@/utils/toast", () => ({
  showError: vi.fn(),
  showSuccess: vi.fn(),
}));

const mockNavigate = vi.fn();
vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

describe("PastosImportar flow", () => {
  const mockedUseAuth = vi.mocked(useAuth);
  const mockedUseLiveQuery = vi.mocked(useLiveQuery);
  const mockedCreateGesture = vi.mocked(createGesture);

  beforeEach(() => {
    localStorage.setItem("gestao_agro_active_fazenda_id", "farm-1");
    vi.clearAllMocks();

    mockedUseAuth.mockReturnValue({
      activeFarmId: "farm-1",
    } as ReturnType<typeof useAuth>);

    mockedUseLiveQuery.mockReturnValue({ farm: "farm-1", animais: [], lotes: [], pastos: [] } as unknown as ReturnType<typeof useLiveQuery>);
    mockedCreateGesture.mockResolvedValue("tx-1");
  });

  it("descarta snapshot da fazenda anterior enquanto carrega a atual", () => {
    mockedUseLiveQuery.mockReturnValue({ farm: "farm-1", animais: [], lotes: [], pastos: [] } as unknown as ReturnType<typeof useLiveQuery>);
    const view = render(<MemoryRouter><PastosImportar /></MemoryRouter>);
    mockedUseAuth.mockReturnValue({ activeFarmId: "farm-2" } as ReturnType<typeof useAuth>);
    view.rerender(<MemoryRouter><PastosImportar /></MemoryRouter>);
    expect(screen.getByRole("status")).toHaveTextContent(/Carregando dados da fazenda/i);
    expect(screen.queryByRole("button", { name: /^Importar \d/ })).not.toBeInTheDocument();
  });

  it("mostra erros depois da oitava linha", () => {
    mockedUseLiveQuery.mockReturnValue({ farm: "farm-1", animais: [], lotes: [], pastos: [] } as unknown as ReturnType<typeof useLiveQuery>);
    render(<MemoryRouter><PastosImportar /></MemoryRouter>);
    fireEvent.change(screen.getByPlaceholderText(/nome;/i), {
      target: { value: ["nome;area_ha", ...Array.from({ length: 10 }, (_, i) => `P-${i};xyz`)].join("\n") },
    });
    expect(screen.getByText(/Linha 11 - area_ha/)).toBeInTheDocument();
  });

  it("importa uma planilha valida de pastos para a fila offline", async () => {
    render(
      <MemoryRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <PastosImportar />
      </MemoryRouter>,
    );

    fireEvent.change(
      screen.getByPlaceholderText(/nome;area_ha;capacidade_ua;tipo_pasto/i),
      {
        target: {
          value: [
            "nome;area_ha;capacidade_ua;tipo_pasto",
            "Piquete 1;12;18;cultivado",
          ].join("\n"),
        },
      },
    );

    const importButton = await screen.findByRole("button", {
      name: /Importar 1 pasto\(s\)/i,
    });

    expect(importButton).toBeEnabled();
    fireEvent.click(importButton);

    await waitFor(() => {
      expect(mockedCreateGesture).toHaveBeenCalledTimes(1);
    });

    expect(mockedCreateGesture.mock.calls[0]?.[0]).toBe("farm-1");
    expect(mockedCreateGesture.mock.calls[0]?.[1]).toMatchObject([
      {
        table: "pastos",
        action: "INSERT",
        record: {
          nome: "Piquete 1",
          area_ha: 12,
          capacidade_ua: 18,
          tipo_pasto: "cultivado",
        },
      },
    ]);
    expect(showSuccess).toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith("/pastos");
  });

  it("importa campos novos de manejo no record do gesto", async () => {
    render(
      <MemoryRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <PastosImportar />
      </MemoryRouter>,
    );

    fireEvent.change(
      screen.getByPlaceholderText(/nome;area_ha;capacidade_ua;tipo_pasto/i),
      {
        target: {
          value: [
            "nome;area_ha;capacidade_ua;tipo_pasto;tipo_area;forrageira_genero;forrageira;cultivar;altura_entrada;altura_saida;capacidade_ua_alvo",
            "Piquete 1;12;18;cultivado;cultivado;Panicum;Mombaca;Massai;35;15;22",
          ].join("\n"),
        },
      },
    );

    fireEvent.click(
      await screen.findByRole("button", {
        name: /Importar 1 pasto\(s\)/i,
      }),
    );

    await waitFor(() => {
      expect(mockedCreateGesture).toHaveBeenCalledTimes(1);
    });

    expect(mockedCreateGesture.mock.calls[0]?.[1]).toMatchObject([
      {
        table: "pastos",
        action: "INSERT",
        record: {
          nome: "Piquete 1",
          tipo_area: "cultivado",
          forrageira_genero: "Panicum",
          forrageira_nome: "Mombaca",
          forrageira_cultivar: "Massai",
          altura_entrada_alvo_cm: 35,
          altura_saida_alvo_cm: 15,
          capacidade_ua_alvo: 22,
        },
      },
    ]);
  });
});

