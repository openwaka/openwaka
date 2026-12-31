/**
 * Read the IANA zone reported by Intl in the browser and apply a preliminary check. auth.ts validates it with
 * isIanaTimeZone from @waka/db.
 */
export function browserTimeZone(): string | null {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return looksLikeIana(zone) ? zone : null;
  } catch {
    return null;
  }
}

export function looksLikeIana(value: unknown): value is string {
  if (typeof value !== "string" || !/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/.test(value) || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Zones listed in the account picker. Use a short common-zone list when the browser lacks supportedValuesOf. */
function listTimeZones(): string[] {
  const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
  try {
    const all = intl.supportedValuesOf?.("timeZone");
    if (all && all.length > 0) return all;
  } catch {
    // Fall back to the short list below.
  }
  return ["Asia/Shanghai", "Asia/Hong_Kong", "Asia/Singapore", "Asia/Tokyo", "Europe/London", "America/New_York", "America/Los_Angeles", "UTC"];
}

/** Picker option with an IANA name as its value and separate display and search fields. */
export type TimeZoneOption = {
  id: string;
  /** Use localized Chinese city names for common zones in the Chinese UI. Otherwise use the final IANA path component. */
  city: string;
  /** For example, UTC+08:00. */
  offset: string;
  /** Current offset in minutes for sorting. */
  minutes: number;
  /** Localized time zone name, such as China Standard Time or Pacific Time. Empty when unavailable. */
  name: string;
  /** Lowercase search text covering the IANA name, city, localized name and offset variants. */
  search: string;
};

/** Common zones at the top of the picker cover markets frequently used by domestic and cross-border sellers. */
export const COMMON_TIME_ZONES = [
  "Asia/Shanghai",
  "Asia/Hong_Kong",
  "Asia/Taipei",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Asia/Seoul",
  "Asia/Kolkata",
  "Asia/Dubai",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Paris",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
  "Australia/Sydney",
  "UTC",
] as const;

const ZH_CITY: Record<string, string> = {
  "Asia/Shanghai": "上海",
  "Asia/Hong_Kong": "香港",
  "Asia/Taipei": "台北",
  "Asia/Macau": "澳门",
  "Asia/Singapore": "新加坡",
  "Asia/Tokyo": "东京",
  "Asia/Seoul": "首尔",
  "Asia/Kolkata": "加尔各答",
  "Asia/Dubai": "迪拜",
  "Asia/Bangkok": "曼谷",
  "Asia/Jakarta": "雅加达",
  "Asia/Kuala_Lumpur": "吉隆坡",
  "Asia/Manila": "马尼拉",
  "Asia/Ho_Chi_Minh": "胡志明市",
  "Europe/London": "伦敦",
  "Europe/Berlin": "柏林",
  "Europe/Paris": "巴黎",
  "Europe/Madrid": "马德里",
  "Europe/Rome": "罗马",
  "Europe/Amsterdam": "阿姆斯特丹",
  "Europe/Moscow": "莫斯科",
  "America/New_York": "纽约",
  "America/Chicago": "芝加哥",
  "America/Denver": "丹佛",
  "America/Los_Angeles": "洛杉矶",
  "America/Toronto": "多伦多",
  "America/Vancouver": "温哥华",
  "America/Mexico_City": "墨西哥城",
  "America/Sao_Paulo": "圣保罗",
  "Australia/Sydney": "悉尼",
  "Australia/Melbourne": "墨尔本",
  "Pacific/Auckland": "奥克兰",
  UTC: "UTC",
};

function zoneParts(id: string, locale: string, now: Date): { offset: string; minutes: number; name: string } {
  let offset = "UTC+00:00";
  let name = "";
  try {
    const longOffset = new Intl.DateTimeFormat("en-US", { timeZone: id, timeZoneName: "longOffset" })
      .formatToParts(now)
      .find((part) => part.type === "timeZoneName")?.value;
    // GMT alone means +00:00. Other offsets look like GMT+08:00.
    if (longOffset && longOffset !== "GMT") offset = longOffset.replace("GMT", "UTC");
  } catch {
    // Keep the default value.
  }
  try {
    name =
      new Intl.DateTimeFormat(locale, { timeZone: id, timeZoneName: "longGeneric" })
        .formatToParts(now)
        .find((part) => part.type === "timeZoneName")?.value ?? "";
  } catch {
    name = "";
  }
  // "UTC" and "GMT+00:00" say the offset over again.
  if (id === "UTC" || /^(UTC|GMT)([+-]|$)/.test(name)) name = "";
  const match = /^UTC([+-])(\d{2}):(\d{2})$/.exec(offset);
  const minutes = match ? (match[1] === "-" ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3])) : 0;
  return { offset, minutes, name };
}

/**
 * Sort picker options by current offset and then city.
 * Include offset variants so "+8", "utc+8" and "8:00" all find UTC+08:00.
 */
export function timeZoneOptions(locale: string, zones: readonly string[] = listTimeZones(), now = new Date()): TimeZoneOption[] {
  const zh = locale.startsWith("zh");
  const options = zones.map((id): TimeZoneOption => {
    const { offset, minutes, name } = zoneParts(id, zh ? "zh-CN" : locale === "pt-BR" ? "pt-BR" : locale === "de" ? "de-DE" : "en-US", now);
    const city = (zh ? ZH_CITY[id] : undefined) ?? (id.split("/").pop() ?? id).replace(/_/g, " ");
    const sign = minutes < 0 ? "-" : "+";
    const hours = Math.floor(Math.abs(minutes) / 60);
    const rest = Math.abs(minutes) % 60;
    const short = `${sign}${hours}${rest ? `:${String(rest).padStart(2, "0")}` : ""}`;
    const search = [id, id.replace(/_/g, " "), city, name, offset, `utc${short}`, `gmt${short}`, short, offset.slice(3)]
      .join(" ")
      .toLowerCase();
    return { id, city, offset, minutes, name, search };
  });
  return options.sort((a, b) => a.minutes - b.minutes || a.city.localeCompare(b.city));
}

/** Match every space-separated search term. */
export function matchesTimeZone(option: TimeZoneOption, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return words.every((word) => option.search.includes(word));
}

/** Legacy zone names that browsers still return, such as Asia/Calcutta from Chrome's supportedValuesOf. */
const LEGACY_ZONE_NAMES: Record<string, string> = {
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Rangoon": "Asia/Yangon",
  "Europe/Kiev": "Europe/Kyiv",
};

/** Map legacy names such as Asia/Calcutta to Asia/Kolkata. Return all other names unchanged. */
export function canonicalTimeZone(id: string): string {
  const modern = LEGACY_ZONE_NAMES[id];
  return modern && looksLikeIana(modern) ? modern : id;
}

/**
 * The zone to show for an account with no saved time zone: the browser's zone when the picker lists it, otherwise UTC.
 * Only a display default; nothing is saved.
 */
export function defaultTimeZone(browser: string | null, zones: readonly string[] = listTimeZones()): string {
  if (!browser || !looksLikeIana(browser)) return "UTC";
  const id = canonicalTimeZone(browser);
  const supported = [...zones, ...COMMON_TIME_ZONES].some((zone) => canonicalTimeZone(zone) === id);
  return supported ? id : "UTC";
}

/**
 * Combine browser-supported zones with common zones (including UTC, which browsers may omit) and extra zones for
 * the current value and browser.
 * Canonicalize and deduplicate IDs. Match legacy names saved on accounts with canonicalTimeZone.
 */
export function pickerTimeZoneIds(extra: readonly (string | null | undefined)[] = [], zones: readonly string[] = listTimeZones()): string[] {
  const ids = new Set<string>();
  for (const id of [...zones, ...COMMON_TIME_ZONES, ...extra]) {
    if (id && looksLikeIana(id)) ids.add(canonicalTimeZone(id));
  }
  return [...ids];
}
