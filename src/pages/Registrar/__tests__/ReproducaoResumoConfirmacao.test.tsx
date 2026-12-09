/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ReproducaoResumoConfirmacao } from "../components/ReproducaoResumoConfirmacao";

describe("revisão do manejo reprodutivo", () => {
  it.each(["positivo", "negativo"])("mostra o resultado %s antes de confirmar", (resultado) => {
    render(<ReproducaoResumoConfirmacao tipoLabel="diagnostico" resultadoDiagnostico={resultado} showCriasGeradas={false} criasGeradas={0} reprodutorLabel={null} observacoes="" />);
    expect(screen.getByText("Resultado:")).toBeVisible();
    expect(screen.getByText(resultado)).toBeVisible();
  });
  it("identifica os animais selecionados na revisão", () => {
    render(<ReproducaoResumoConfirmacao tipoLabel="IA" animais={["J07-MAT-003", "J07-MAT-004", "Identificação indisponível"]} showCriasGeradas={false} criasGeradas={0} reprodutorLabel={null} observacoes="" />);
    expect(screen.getByText("J07-MAT-003")).toBeVisible();
    expect(screen.getByText("J07-MAT-004")).toBeVisible();
    expect(screen.getByText("Identificação indisponível")).toBeVisible();
  });
});
