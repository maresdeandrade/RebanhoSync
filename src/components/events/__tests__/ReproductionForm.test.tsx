/** @vitest-environment jsdom */
import "@testing-library/jest-dom";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useLiveQuery } from "dexie-react-hooks";

import {
  ReproductionForm,
  type ReproductionEventData,
} from "@/components/events/ReproductionForm";

vi.mock("dexie-react-hooks");

describe("ReproductionForm", () => {
  const mockedUseLiveQuery = vi.mocked(useLiveQuery);

  function queueLiveQueryResults(...values: unknown[]) {
    values.forEach((value) => {
      mockedUseLiveQuery.mockReturnValueOnce(value as never);
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("permite informar a data efetiva do manejo", () => {
    const onChange = vi.fn();
    queueLiveQueryResults([], []);
    render(<ReproductionForm fazendaId="farm-1" animalId="animal-1" permiteDataOcorrencia
      data={{ tipo: "cobertura", machoId: null, observacoes: "" }} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Data do manejo"), { target: { value: "2026-02-28" } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ dataOcorrencia: "2026-02-28" }));
  });

  it("mantém a data do parto coerente com a ocorrência", () => {
    const onChange = vi.fn();
    queueLiveQueryResults([], []);
    render(<ReproductionForm fazendaId="farm-1" animalId="animal-1" permiteDataOcorrencia
      data={{ tipo: "parto", machoId: null, observacoes: "", numeroCrias: 1,
        crias: [{ localId: "calf", identificacao: "", sexo: "F" }] }} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Data real do parto"), { target: { value: "2026-05-01" } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ dataParto: "2026-05-01", dataOcorrencia: "2026-05-01" }));
  });

  it("ensures at least one calf draft for parto", () => {
    const onChange = vi.fn();
    const data: ReproductionEventData = {
      tipo: "parto",
      machoId: null,
      observacoes: "",
    };

    queueLiveQueryResults([], []);

    render(
      <ReproductionForm
        fazendaId="farm-1"
        animalId="animal-1"
        data={data}
        onChange={onChange}
      />,
    );

    const nextData = onChange.mock.calls.at(-1)?.[0] as ReproductionEventData;

    expect(nextData.numeroCrias).toBe(1);
    expect(nextData.crias).toHaveLength(1);
    expect(nextData.crias?.[0].sexo).toBeUndefined();
    expect(nextData.crias?.[0].resultado).toBeUndefined();
    expect(screen.getByText("Parto e crias")).toBeInTheDocument();
  });

  it("permite registrar natimorto sem solicitar cadastro de cria", () => {
    const onChange = vi.fn();
    queueLiveQueryResults([], []);
    render(<ReproductionForm fazendaId="farm-1" data={{ tipo: "parto", machoId: null, observacoes: "", numeroCrias: 1,
      crias: [{ localId: "stillborn", identificacao: "", resultado: "natimorto" }] }} onChange={onChange} />);
    expect(screen.getByRole("button", { name: "Natimorto" })).toBeInTheDocument();
    expect(screen.getByText("Sexo do natimorto (se conhecido)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Não informado" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Macho" }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ crias: [expect.objectContaining({ resultado: "natimorto", sexo: "M" })] }));
    expect(screen.queryByLabelText("Identificacao")).not.toBeInTheDocument();
  });

  it("permite informar paternidade confirmada sem preenchê-la por padrão", async () => {
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
    const onChange = vi.fn();
    queueLiveQueryResults([], [{ id: "bull", identificacao: "Touro 1" }]);
    render(<ReproductionForm fazendaId="farm-1" data={{ tipo: "parto", machoId: null, observacoes: "", numeroCrias: 1,
      crias: [{ localId: "calf", identificacao: "", resultado: "vivo", sexo: "F" }] }} onChange={onChange} />);
    const sire = screen.getByLabelText("Pai confirmado para todas as crias vivas (opcional)");
    expect(sire).toHaveTextContent("Não informado");
    fireEvent.keyDown(sire, { key: "ArrowDown" });
    fireEvent.keyDown(await screen.findByRole("option", { name: "Touro 1" }), { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ machoId: "bull" }));
  });

  it("shows diagnostico result controls", () => {
    const onChange = vi.fn();
    const data: ReproductionEventData = {
      tipo: "diagnostico",
      machoId: null,
      observacoes: "",
      resultadoDiagnostico: "positivo",
    };

    queueLiveQueryResults([], []);

    render(
      <ReproductionForm
        fazendaId="farm-1"
        animalId="animal-1"
        data={data}
        onChange={onChange}
      />,
    );

    expect(screen.getByText("Resultado do diagnostico")).toBeInTheDocument();
    expect(screen.getByText("Data prevista do parto")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Inconclusivo" })).not.toBeInTheDocument();
    expect(screen.getByText(/resultado inconclusivo ainda não está disponível/i)).toBeInTheDocument();
  });

  it("hides diagnostico result controls for cobertura", () => {
    const onChange = vi.fn();
    const data: ReproductionEventData = {
      tipo: "cobertura",
      machoId: null,
      observacoes: "",
    };

    queueLiveQueryResults([], []);

    render(
      <ReproductionForm
        fazendaId="farm-1"
        animalId="animal-1"
        data={data}
        onChange={onChange}
      />,
    );

    expect(screen.queryByText("Resultado do diagnostico")).not.toBeInTheDocument();
    expect(screen.getByText("Servico e reprodutor")).toBeInTheDocument();
  });
});
