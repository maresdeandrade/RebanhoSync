/** @vitest-environment jsdom */
import "@testing-library/jest-dom";
import "fake-indexeddb/auto";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { useLiveQuery } from "dexie-react-hooks";
import { useAuth } from "@/hooks/useAuth";
import { useLotes } from "@/hooks/useLotes";
import { createGesture } from "@/lib/offline/ops";
import { DEFAULT_FARM_LIFECYCLE_CONFIG } from "@/lib/farms/lifecycleConfig";
import { showError, showSuccess } from "@/utils/toast";
import { trackPilotMetric } from "@/lib/telemetry/pilotMetrics";
import AnimaisImportar from "@/pages/AnimaisImportar";

vi.mock("@/hooks/useAuth");
vi.mock("@/lib/import/importOwnership", () => ({ beginImportOwnership: async () => ({ userId: "test-owner", assertSync: () => {}, assertCurrent: async () => {}, assertTransactionOwner: async () => {}, close: () => {} }) }));
vi.mock("@/lib/telemetry/pilotMetrics", () => ({ trackPilotMetric: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/components/import/ImportHistory", () => ({ ImportHistory: () => null }));
vi.mock("@/hooks/useLotes", () => ({ useLotes: vi.fn() }));
vi.mock("dexie-react-hooks", () => ({ useLiveQuery: vi.fn() }));
vi.mock("@/lib/offline/ops", () => ({
  createGesture: vi.fn(),
  getCreateGestureDiagnostic: vi.fn(() => undefined),
}));
vi.mock("@/utils/toast", () => ({ showError: vi.fn(), showSuccess: vi.fn() }));

const mockNavigate = vi.fn();
vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return { ...actual, useNavigate: () => mockNavigate };
});

describe("AnimaisImportar flow", () => {
  const mockedUseAuth = vi.mocked(useAuth);
  const mockedUseLotes = vi.mocked(useLotes);
  const mockedUseLiveQuery = vi.mocked(useLiveQuery);
  const mockedCreateGesture = vi.mocked(createGesture);

  beforeEach(() => {
    localStorage.setItem("gestao_agro_active_fazenda_id", "farm-1");
    vi.clearAllMocks();
    mockedUseAuth.mockReturnValue({
      activeFarmId: "farm-1",
      farmLifecycleConfig: DEFAULT_FARM_LIFECYCLE_CONFIG,
    } as ReturnType<typeof useAuth>);
    mockedUseLotes.mockReturnValue([] as ReturnType<typeof useLotes>);
    mockedUseLiveQuery.mockReturnValue({ farm: "farm-1", animais: [], lotes: [], pastos: [] } as unknown as ReturnType<typeof useLiveQuery>);
    mockedCreateGesture.mockResolvedValue("tx-1");
    vi.mocked(trackPilotMetric).mockResolvedValue(undefined);
  });

  it("descarta snapshot da fazenda anterior enquanto carrega a atual", () => {
    mockedUseLiveQuery.mockReturnValue({ farm: "farm-1", animais: [], lotes: [], pastos: [] } as unknown as ReturnType<typeof useLiveQuery>);
    const view = render(<MemoryRouter><AnimaisImportar /></MemoryRouter>);
    mockedUseAuth.mockReturnValue({ activeFarmId: "farm-2", farmLifecycleConfig: DEFAULT_FARM_LIFECYCLE_CONFIG } as ReturnType<typeof useAuth>);
    view.rerender(<MemoryRouter><AnimaisImportar /></MemoryRouter>);
    expect(screen.getByRole("status")).toHaveTextContent(/Carregando dados da fazenda/i);
    expect(screen.queryByRole("button", { name: /^Importar \d/ })).not.toBeInTheDocument();
  });

  it("aguarda listas para validar e não apresenta zero durante carregamento", () => {
    mockedUseLiveQuery.mockReturnValue(undefined);
    mockedUseLotes.mockReturnValue(undefined as ReturnType<typeof useLotes>);
    render(<MemoryRouter><AnimaisImportar /></MemoryRouter>);
    fireEvent.change(screen.getByPlaceholderText(/identificacao;sexo/i), {
      target: { value: "identificacao;sexo\nA-001;F" },
    });
    expect(screen.getByRole("status")).toHaveTextContent(/Carregando dados da fazenda/i);
    expect(screen.queryByRole("button", { name: /Importar 1 animal/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/0 lote\(s\) disponivel/)).not.toBeInTheDocument();
  });

  it("exibe a identificação de apresentação e mantém a chave interna normalizada", () => {
    render(<MemoryRouter><AnimaisImportar /></MemoryRouter>);
    fireEvent.change(screen.getByPlaceholderText(/identificacao;sexo/i), { target: { value: "identificacao;sexo\nÁ B;F" } });
    expect(screen.getByText("Á B")).toBeInTheDocument();
  });

  it("identifica pelo valor original a linha rejeitada", () => {
    render(<MemoryRouter><AnimaisImportar /></MemoryRouter>);
    fireEvent.change(screen.getByPlaceholderText(/identificacao;sexo/i), { target: { value: "identificacao;sexo;lote\nÁ B;F;Inexistente" } });
    expect(screen.getByText("Á B")).toBeInTheDocument();
    expect(screen.getByText(/não encontrado na fazenda ativa/i)).toBeInTheDocument();
  });

  it("exibe os erros de todas as linhas, inclusive após a oitava", () => {
    render(<MemoryRouter><AnimaisImportar /></MemoryRouter>);
    fireEvent.change(screen.getByPlaceholderText(/identificacao;sexo/i), {
      target: { value: ["identificacao;sexo", ...Array.from({ length: 10 }, (_, i) => `A-${i};X`)].join("\n") },
    });
    expect(screen.getByText(/Linha 11 · sexo/)).toBeInTheDocument();
  });

  it("não navega nem anuncia sucesso após troca de fazenda durante telemetria", async () => {
    let finish!: () => void;
    vi.mocked(trackPilotMetric).mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    render(<MemoryRouter><AnimaisImportar /></MemoryRouter>);
    fireEvent.change(screen.getByPlaceholderText(/identificacao;sexo/i), { target: { value: "identificacao;sexo\nA-001;F" } });
    fireEvent.click(screen.getByRole("button", { name: /Importar 1 animal/i }));
    await waitFor(() => expect(trackPilotMetric).toHaveBeenCalled());
    localStorage.setItem("gestao_agro_active_fazenda_id", "farm-2");
    finish();
    await waitFor(() => expect(screen.getByRole("button", { name: /Importar 1 animal/i })).toBeEnabled());
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(showSuccess).not.toHaveBeenCalled();
  });

  it("usa o preview V2 e o writer canônico antes de enfileirar o animal", async () => {
    render(
      <MemoryRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <AnimaisImportar />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByPlaceholderText(/identificacao;sexo/i), {
      target: {
        value: [
          "identificacao;sexo;especie;lote;data_nascimento;data_entrada;origem;raca;nome;rfid;schema_version;template_version",
          "A-001;F;bovino;;2024-01-10;;nascimento;nelore;Estrela;;2;import-v2",
        ].join("\n"),
      },
    });

    const importButton = await screen.findByRole("button", {
      name: /Importar 1 animal\(is\)/i,
    });
    expect(importButton).toBeEnabled();
    fireEvent.click(importButton);

    await waitFor(() => {
      expect(mockedCreateGesture).toHaveBeenCalledTimes(1);
    });

    expect(mockedCreateGesture.mock.calls[0]?.[0]).toBe("farm-1");
    expect(mockedCreateGesture.mock.calls[0]?.[1]).toMatchObject([
      {
        table: "animais",
        action: "INSERT",
        record: {
          identificacao: "A-001",
          sexo: "F",
          fazenda_id: "farm-1",
          pai_id: null,
          mae_id: null,
        },
      },
    ]);
    await waitFor(() => {
      expect(showSuccess).toHaveBeenCalled();
      expect(mockNavigate).toHaveBeenCalledWith("/animais");
    });
  });

  it("cancelar um preview válido não cria registros nem operações", async () => {
    render(
      <MemoryRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <AnimaisImportar />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByPlaceholderText(/identificacao;sexo/i), {
      target: {
        value: ["identificacao;sexo;especie", "CANCEL-001;F;bovino"].join("\n"),
      },
    });

    expect(
      await screen.findByRole("button", { name: /Importar 1 animal\(is\)/i }),
    ).toBeEnabled();
    expect(mockedCreateGesture).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: "Voltar para animais" }),
    );

    expect(mockNavigate).toHaveBeenCalledWith("/animais");
    expect(mockedCreateGesture).not.toHaveBeenCalled();
    expect(showSuccess).not.toHaveBeenCalled();
  });

  it("exibe coluna inválida e não oferece enqueue nem retry para cabeçalho malformado", async () => {
    render(
      <MemoryRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <AnimaisImportar />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByPlaceholderText(/identificacao;sexo/i), {
      target: {
        value: "identificacao;sexo;data\\_nascimento\nA-001;F;2024-01-10",
      },
    });

    expect(
      await screen.findByText(/Coluna inválida "data\\_nascimento"/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Importar 0 animal\(is\)/i }),
    ).toBeDisabled();
    expect(mockedCreateGesture).not.toHaveBeenCalled();
    expect(showError).not.toHaveBeenCalledWith(
      expect.stringMatching(/aguardam retry/i),
    );
  });

  it("apresenta conflito de identidade surgido após a prévia sem navegar", async () => {
    mockedCreateGesture.mockRejectedValueOnce(
      Object.assign(new Error("ANIMAL_IDENTIFICATION_DUPLICATE"), {
        code: "ANIMAL_IDENTIFICATION_DUPLICATE",
        identification: "A-001",
      }),
    );

    render(
      <MemoryRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <AnimaisImportar />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByPlaceholderText(/identificacao;sexo/i), {
      target: { value: "identificacao;sexo\nA-001;F" },
    });

    fireEvent.click(
      await screen.findByRole("button", {
        name: /Importar 1 animal\(is\)/i,
      }),
    );

    await waitFor(() => {
      expect(showError).toHaveBeenCalledWith(
        expect.stringContaining(
          "1 linha(s) entraram em conflito após a prévia",
        ),
      );
    });
    expect(showSuccess).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});
