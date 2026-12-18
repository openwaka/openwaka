/** Only an explicit Allow on a Google Ads landing creates this host-only cookie. */
export const GOOGLE_CLICK_COOKIE = "waka_google_click";
export const GOOGLE_CLICK_PATH = "/api/auth";
export const GOOGLE_CLICK_SECONDS = 90 * 86_400;
const CLICK_KEYS = ["gclid", "gbraid", "wbraid"] as const;
type ClickKey = typeof CLICK_KEYS[number];
type Click = { key: ClickKey; id: string };

function validId(id: string) {
  return /^[A-Za-z0-9_-]{1,512}$/.test(id);
}

/** Keep one opaque click, preferring gclid. Never merge IDs from different visits. */
export function landingClick(params: Pick<URLSearchParams, "getAll">): Click | undefined {
  for (const key of CLICK_KEYS) {
    const ids = params.getAll(key);
    if (ids.length === 1 && validId(ids[0])) return { key, id: ids[0] };
  }
}

export function consentedClick(click: Click, landedAt: number) {
  return `${Math.floor(landedAt)}.${click.key}.${click.id}`;
}

/** Revalidate browser input both on sign-up and when reading the short-lived attribution. */
export function readClick(raw: string | null | undefined, at: Date) {
  if (!raw || raw.length > 550) return;
  const parts = raw.split(".");
  const [time, key, id] = parts;
  if (parts.length !== 3 || !/^\d{13}$/.test(time) || !CLICK_KEYS.some(k => k === key) || !validId(id)) return;
  const age = at.getTime() - Number(time);
  if (age < 0 || age >= GOOGLE_CLICK_SECONDS * 1000) return;
  return { [key]: id, click_time: new Date(Number(time)).toISOString() };
}
