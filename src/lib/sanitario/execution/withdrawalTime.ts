const zone = "America/Sao_Paulo";
export function nominalWithdrawalDate(instant: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(instant));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}
export function addNominalWithdrawalDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}
export function withdrawalMidnightUtc(date: string): number {
  const [year, month, day] = date.split("-").map(Number);
  const target = Date.UTC(year, month - 1, day);
  let candidate = target;
  for (let attempt = 0; attempt < 3; attempt++) {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(candidate));
    const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(item => item.type === type)?.value ?? 0);
    candidate += target - Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
  }
  return candidate;
}
export function calculateWithdrawalEnd(reference: string, value: number, unit: "days" | "hours") {
  if (!Number.isInteger(value) || value <= 0 || !Number.isFinite(Date.parse(reference))) throw new Error("SANITARY_WITHDRAWAL_PERIOD_INVALID");
  if (unit === "hours") {
    const endsAt = new Date(Date.parse(reference) + value * 3_600_000).toISOString();
    return { endsAt, endsOn: nominalWithdrawalDate(endsAt) };
  }
  const endsOn = addNominalWithdrawalDays(nominalWithdrawalDate(reference), value);
  return { endsAt: new Date(withdrawalMidnightUtc(addNominalWithdrawalDays(endsOn, 1)) - 1).toISOString(), endsOn };
}
export function withdrawalDayBounds(instant: string) {
  const day = nominalWithdrawalDate(instant);
  return { start: new Date(withdrawalMidnightUtc(day)).toISOString(), end: new Date(withdrawalMidnightUtc(addNominalWithdrawalDays(day, 1)) - 1).toISOString() };
}
