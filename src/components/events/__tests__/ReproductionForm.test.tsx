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
    expect(screen.getByText("Parto e crias")).toBeInTheDocument();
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
