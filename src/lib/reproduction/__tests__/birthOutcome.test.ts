import { describe, expect, it } from "vitest";
import { formatBirthOutcome } from "../birthOutcome";

describe("informação factual do parto", () => {
  it("distingue nascidos vivos e natimortos e apresenta sexo conhecido", () => {
    expect(formatBirthOutcome({ numero_crias: 2, resultados_crias: ["vivo", "natimorto"],
      detalhes_natimortos: [{ ordem: 2, sexo: "M" }] })).toBe("Vivos: 1 · Natimortos: 1 · Natimorto 2: macho");
  });
  it("não presume resultado em registros anteriores ou contraditórios", () => {
    expect(formatBirthOutcome({ numero_crias: 2 })).toBeNull();
    expect(formatBirthOutcome({ numero_crias: 2, resultados_crias: ["vivo"] })).toBeNull();
    expect(formatBirthOutcome({ numero_crias: 1, resultados_crias: ["desconhecido"] })).toBeNull();
  });
});
