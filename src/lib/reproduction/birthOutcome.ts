/** Render only recorded birth outcomes; older records may not contain them. */
export function formatBirthOutcome(payload: Record<string, unknown>): string | null {
  const outcomes = payload.resultados_crias;
  if (!Array.isArray(outcomes) || outcomes.length === 0 ||
      outcomes.some(value => value !== "vivo" && value !== "natimorto") ||
      (typeof payload.numero_crias === "number" && payload.numero_crias !== outcomes.length)) return null;
  const live = outcomes.filter(value => value === "vivo").length;
  const parts = [`Vivos: ${live}`, `Natimortos: ${outcomes.length - live}`];
  if (Array.isArray(payload.detalhes_natimortos)) {
    for (const value of payload.detalhes_natimortos) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const detail = value as Record<string, unknown>;
      const ordinal = detail.ordem;
      if (typeof ordinal !== "number" || !Number.isInteger(ordinal) || ordinal < 1 || outcomes[ordinal - 1] !== "natimorto" ||
          (detail.sexo !== "M" && detail.sexo !== "F")) continue;
      parts.push(`Natimorto ${ordinal}: ${detail.sexo === "M" ? "macho" : "fêmea"}`);
    }
  }
  return parts.join(" · ");
}
