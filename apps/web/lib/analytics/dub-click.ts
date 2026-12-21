/** Dub's default last-click attribution window. Email reservations follow separate program rules. */
export const DUB_WINDOW_DAYS = 90;

export function validDubClick(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}
