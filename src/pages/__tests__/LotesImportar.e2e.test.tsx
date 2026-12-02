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
import LotesImportar from "@/pages/LotesImportar";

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

describe("LotesImportar flow", () => {
  const mockedUseAuth = vi.mocked(useAuth);
  const mockedUseLiveQuery = vi.mocked(useLiveQuery);
  const mockedCreateGesture = vi.mocked(createGesture);

  beforeEach(() => {
    localStorage.setItem("gestao_agro_active_fazenda_id", "farm-1");
    vi.clearAllMocks();

    mockedUseAuth.mockReturnValue({
      activeFarmId: "farm-1",
    } as ReturnType<typeof useAuth>);

    mockedCreateGesture.mockResolvedValue("tx-1");
  });

  it("descarta snapshot da fazenda anterior enquanto carrega a atual", () => {
    mockedUseLiveQuery.mockReturnValue({ farm: "farm-1", animais: [], lotes: [], pastos: [] } as unknown as ReturnType<typeof useLiveQuery>);
    const view = render(<MemoryRouter><LotesImportar /></MemoryRouter>);
    mockedUseAuth.mockReturnValue({ activeFarmId: "farm-2" } as ReturnType<typeof useAuth>);
    view.rerender(<MemoryRouter><LotesImportar /></MemoryRouter>);
    expect(screen.getByRole("status")).toHaveTextContent(/Carregando dados da fazenda/i);
    expect(screen.queryByRole("button", { name: /^Importar \d/ })).not.toBeInTheDocument();
  });

  it("mostra erros depois da oitava linha", () => {
    mockedUseLiveQuery.mockReturnValue({ farm: "farm-1", animais: [], lotes: [], pastos: [] } as unknown as ReturnType<typeof useLiveQuery>);
    render(<MemoryRouter><LotesImportar /></MemoryRouter>);
    fireEvent.change(screen.getByPlaceholderText(/nome;/i), {
      target: { value: ["nome;status", ...Array.from({ length: 10 }, (_, i) => `L-${i};X`)].join("\n") },
    });
    expect(screen.getByText(/Linha 11 - status/)).toBeInTheDocument();
  });

  it("importa lotes validos vinculando o pasto existente", async () => {
    mockedUseLiveQuery.mockReturnValue({ farm: "farm-1", lotes: [], animais: [], pastos: [{ id: "pasto-1", nome: "Piquete 1", fazenda_id: "farm-1", deleted_at: null }] } as unknown as ReturnType<typeof useLiveQuery>);

    render(
      <MemoryRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <LotesImportar />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByPlaceholderText(/nome;status;pasto;observacoes/i), {
      target: {
        value: [
          "nome;status;pasto",
          "Matrizes;ativo;Piquete 1",
        ].join("\n"),
      },
    });

    const importButton = await screen.findByRole("button", {
      name: /Importar 1 lote\(s\)/i,
    });

    expect(importButton).toBeEnabled();
    fireEvent.click(importButton);

    await waitFor(() => {
      expect(mockedCreateGesture).toHaveBeenCalledTimes(1);
    });

    expect(mockedCreateGesture.mock.calls[0]?.[1]).toMatchObject([
      {
        table: "lotes",
        action: "INSERT",
        record: {
          nome: "Matrizes",
          status: "ativo",
          pasto_id: "pasto-1",
        },
      },
    ]);
    expect(showSuccess).toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith("/lotes");
  });

  it("bloqueia a importacao quando o pasto informado nao existe", async () => {
    mockedUseLiveQuery.mockReturnValue({ farm: "farm-1", animais: [], lotes: [], pastos: [] } as unknown as ReturnType<typeof useLiveQuery>);

    render(
      <MemoryRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <LotesImportar />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByPlaceholderText(/nome;status;pasto;observacoes/i), {
      target: {
        value: [
          "nome;status;pasto",
          "Matrizes;ativo;Pasto Fantasma",
        ].join("\n"),
      },
    });

    const importButton = await screen.findByRole("button", {
      name: /Importar 0 lote\(s\)/i,
    });

    expect(importButton).toBeDisabled();
    expect(
      screen.getByText(/Pasto "Pasto Fantasma" nao encontrado na fazenda ativa\./i),
    ).toBeInTheDocument();
  });

  it("mostra no botao somente as linhas elegiveis em um arquivo misto", async () => {
    mockedUseLiveQuery.mockReturnValue({ farm: "farm-1", animais: [], lotes: [], pastos: [] } as unknown as ReturnType<typeof useLiveQuery>);

    render(
      <MemoryRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <LotesImportar />
      </MemoryRouter>,
    );

    fireEvent.change(
      screen.getByPlaceholderText(/nome;status;pasto;observacoes/i),
      {
        target: {
          value: ["nome;status;pasto", "Matrizes;ativo;", ";ativo;"].join(
            "\n",
          ),
        },
      },
    );

    expect(
      await screen.findByRole("button", { name: /Importar 1 lote\(s\)/i }),
    ).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: /Importar 2 lote\(s\)/i }),
    ).not.toBeInTheDocument();
  });
});

