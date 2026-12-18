import type messages from "@/messages/en.json";

export type CreatorCopy = typeof messages.CreatorProgram;
export const platforms = ["LinkedIn", "X", "Instagram", "YouTube", "TikTok"] as const;
export type Platform = (typeof platforms)[number];

/** Match individual posts only. Having a well-formed URL does not prove ownership or visibility. */
export function postPlatform(input: string): Platform | null {
  try {
    const url = new URL(input.trim());
    if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
    const host = url.hostname.replace(/^(?:www|m)\./, "");
    const path = url.pathname;
    switch (host) {
      case "x.com":
      case "twitter.com":
        return /^\/(?:\w+|i\/web)\/status\/\d+\/?$/.test(path) ? "X" : null;
      case "linkedin.com":
        return /^\/(?:posts\/[\w%-]+|feed\/update\/urn:li:(?:activity|share|ugcPost):\d+)\/?$/.test(path) ? "LinkedIn" : null;
      case "instagram.com":
        return /^\/(?:[\w.]+\/)?(?:p|reels?)\/[\w-]+\/?$/.test(path) ? "Instagram" : null;
      case "youtube.com":
        return (path === "/watch" && /^[\w-]{11}$/.test(url.searchParams.get("v") ?? "")) ||
          /^\/(?:shorts|live)\/[\w-]{11}\/?$/.test(path) ? "YouTube" : null;
      case "youtu.be":
        return /^\/[\w-]{11}\/?$/.test(path) ? "YouTube" : null;
      case "tiktok.com":
        return /^\/(?:@[\w.]+\/(?:video|photo)\/\d+|t\/[\w-]+)\/?$/.test(path) ? "TikTok" : null;
      case "vm.tiktok.com":
      case "vt.tiktok.com":
        return /^\/[\w-]+\/?$/.test(path) ? "TikTok" : null;
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/** Keep tracking parameters and share tokens out of review messages. */
export function postLink(input: string) {
  const url = new URL(input.trim());
  const video = url.searchParams.get("v");
  url.search = "";
  url.hash = "";
  if (url.pathname === "/watch" && video) url.searchParams.set("v", video);
  return url.href;
}

/** Proposed campaign schedule. The page stays in preview until the launch values are approved. */
export const creditSteps = [4_000, 12_000, 32_000, 80_000, 160_000] as const;
export const reachSteps = {
  LinkedIn: [500, 2_000, 5_000, 15_000, 30_000],
  X: [500, 3_000, 15_000, 30_000, 100_000],
  Instagram: [500, 3_000, 15_000, 30_000, 200_000],
  YouTube: [500, 2_000, 10_000, 30_000, 80_000],
  TikTok: [500, 3_000, 10_000, 30_000, 70_000],
} as const satisfies Record<Platform, readonly number[]>;

/** Accept a pasted integer in the page locale without reinterpreting decimals. */
export function normalizeReach(raw: string, locale: string) {
  const value = raw.trim();
  const grouped = locale === "de" || locale === "pt-BR"
    ? /^[1-9]\d{0,2}(?:\.\d{3})+$/
    : /^[1-9]\d{0,2}(?:,\d{3})+$/;
  if (grouped.test(value) || /^[1-9]\d{0,2}(?:[ \u00a0\u202f]\d{3})+$/.test(value)) {
    return value.replace(/\D/g, "");
  }
  return value;
}

export function estimate(platform: Platform, raw: string) {
  if (!/^\d{1,12}$/.test(raw)) return null;
  const count = Number(raw);
  const steps = reachSteps[platform];
  const index = steps.filter(threshold => count >= threshold).length - 1;
  const next = steps[index + 1];
  return { index, credits: creditSteps[index] ?? 0, remaining: next ? next - count : 0 };
}

export type CreatorAccount = {
  userId: string;
  email: string;
  workspaces: { id: string; name: string }[];
};

export const proofLimit = 3 * 1024 * 1024;
export const recordingLimit = 4_000_000;

export function evidenceFor(platform: Platform, count: number) {
  if (platform === "LinkedIn" && count >= 15_000) return "recording";
  return platform === "YouTube" || platform === "X" ? "optional" : "screenshot";
}

/** Store a creator-supplied link only. Never request it or follow redirects. */
export function validRecordingLink(raw: string) {
  if (!raw || raw.length > 1500 || /\s/.test(raw)) return false;
  try {
    const link = new URL(raw);
    return link.protocol === "https:" && !link.username && !link.password && !link.port &&
      link.hostname.includes(".") && link.pathname.length > 1;
  } catch {
    return false;
  }
}

/** Resolve common aliases to the same platform-specific ID without fetching untrusted URLs. */
export function postIdentity(raw: string) {
  const platform = postPlatform(raw);
  if (!platform) return null;
  const url = postLink(raw);
  const parsed = new URL(url);
  const path = parsed.pathname.replace(/\/$/, "");
  const tail = path.split("/").at(-1);
  let id = tail;
  if (platform === "YouTube") id = parsed.searchParams.get("v") ?? tail;
  if (platform === "TikTok" && !/^\/@[\w.]+\/(video|photo)\/\d+$/.test(path)) return null;
  if (platform === "LinkedIn") {
    id = path.match(/(?:activity|share|ugcPost)[:-](\d+)(?:[-/]|$)/)?.[1] ??
      path.match(/-(\d{16,})(?:-|$)/)?.[1];
  }
  return id ? { platform, url, key: platform + ":" + id } : null;
}

/** Compare calendar dates in the creator's local timezone. The reviewer verifies the real publication timestamp. */
export function creatorWindow(now: number, offset: number) {
  const local = now - offset * 60_000;
  const day = (time: number) => new Date(time).toISOString().slice(0, 10);
  return { first: day(local - 30 * 86_400_000), today: day(local) };
}

export function eligibleDay(day: string, now: number, offset: number) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isInteger(offset) || Math.abs(offset) > 840) return false;
  const time = Date.parse(day);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== day) return false;
  const { first, today } = creatorWindow(now, offset);
  return first <= day && day <= today;
}

export function postHandle(raw: string) {
  const post = postIdentity(raw);
  if (!post) return "";
  const path = new URL(post.url).pathname;
  if (post.platform === "TikTok") return path.split("/")[1].slice(1);
  if (post.platform === "X" && !path.startsWith("/i/")) return path.split("/")[1];
  if (post.platform === "Instagram") return path.match(/^\/([\w.]+)\/(?:p|reels?)\//)?.[1] ?? "";
  return "";
}

export function submissionHandle(input: string, url: string) {
  const name = input.trim().replace(/^@/, "");
  if (!/^[\p{L}\p{N}\p{M}._-]{1,100}$/u.test(name)) return null;
  const expected = postHandle(url);
  return expected && expected.toLowerCase() !== name.toLowerCase() ? null : name;
}
