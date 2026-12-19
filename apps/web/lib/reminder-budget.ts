/** Format the integer micros directly, including amounts near Number.MAX_SAFE_INTEGER. */
export function formatBudgetInput(micros: number | null | undefined): string {
  if (micros == null) return "";
  const digits = String(micros).padStart(7, "0");
  const fraction = digits.slice(-6).replace(/0+$/, "").padEnd(2, "0");
  return digits.slice(0, -6) + "." + fraction;
}

export function parseBudgetInput(raw: string): { ok: true; micros: number | null } | { ok: false } {
  const value = raw.trim();
  if (!value) return { ok: true, micros: null };
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(value);
  if (!match) return { ok: false };
  const micros = Number(match[1] + (match[2] ?? "").padEnd(6, "0"));
  return Number.isSafeInteger(micros) ? { ok: true, micros } : { ok: false };
}
