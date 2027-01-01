import "server-only";
import { createHash, createHmac } from "node:crypto";

export type LiveDataResult<T = Record<string, unknown>> = {
  rows: T[];
  updatedAt: string | null;
  stale: boolean;
  stopped: boolean;
  preview: boolean;
  nextRefreshAt: string | null;
};

const LIVE_DATA_RETRY_MS = 60_000;

type SiteNotice = { type: string; summary: string; link?: string } &
  ({ formId: string; data: { id: string } } | { formId?: never; data?: never });

const validId = (id: unknown) => typeof id === "string" && /^[A-Za-z0-9_.:/#@+=-]{1,128}$/.test(id);

/**
 * Call after commit. Include formId and data.id only for events that happen once per record, like submission.
 * Omit both for repeatable changes, like approving again. Missing or invalid pairs fall back to a fresh notice.
 */
export async function notifyWaka(event: SiteNotice) {
  const url = process.env.WAKA_EVENT_URL, secret = process.env.WAKA_EVENT_SECRET;
  if (!url || !secret) return false;
  try {
    const { type, summary, link, formId } = event;
    const id = event.data?.id;
    const form = validId(formId) && validId(id);
    if (!form && ("formId" in event || "data" in event)) {
      console.error("Setall event omits both IDs because a form or record ID is missing or invalid");
    }
    const eventId = form ? createHash("sha256").update(JSON.stringify([type, formId, id])).digest("hex") : crypto.randomUUID();
    const body = JSON.stringify({ type, summary, link, ...(form && { formId, data: { id } }) });
    const response = await fetch(url, {
      method: "POST", body, signal: AbortSignal.timeout(8000),
      headers: { "content-type": "application/json", "x-waka-event-id": eventId, "x-waka-signature": "sha256=" + createHmac("sha256", secret).update(body).digest("hex") },
    });
    if (!response.ok) console.error("Setall event failed", response.status);
    return response.ok;
  } catch (error) {
    console.error("Setall event failed", error instanceof Error ? error.name : "unknown");
    return false;
  }
}

/**
 * Loads one live connected-account source for the signed-in person. Client rows are filtered on Waka's server using
 * the signed-in member's account. Never throws; returns `preview: true` on preview deployments and `stopped: true`
 * when disconnected or unavailable.
 */
export async function liveData<T = Record<string, unknown>>(name: string): Promise<LiveDataResult<T>> {
  const { requireMember } = await import("./member");
  const member = await requireMember();
  if (process.env.WAKA_SITE_PREVIEW === "1") {
    return { rows: [], updatedAt: null, stale: false, stopped: false, preview: true, nextRefreshAt: null };
  }
  const url = process.env.WAKA_DATA_URL, secret = process.env.WAKA_DATA_SECRET;
  if (!url || !secret) return { rows: [], updatedAt: null, stale: true, stopped: true, preview: false, nextRefreshAt: null };
  const timestamp = String(Date.now());
  const body = JSON.stringify({ role: member.role, account: member.account, names: [name] });
  const signature = "sha256=" + createHmac("sha256", secret).update(timestamp + "." + body).digest("hex");
  try {
    const response = await fetch(url, {
      method: "POST", body, cache: "no-store", signal: AbortSignal.timeout(30_000),
      headers: { "content-type": "application/json", "x-waka-timestamp": timestamp, "x-waka-signature": signature },
    });
    if (!response.ok) {
      const stopped = response.status === 404;
      return {
        rows: [], updatedAt: null, stale: true, stopped, preview: false,
        nextRefreshAt: stopped ? null : new Date(Date.now() + LIVE_DATA_RETRY_MS).toISOString(),
      };
    }
    const payload = await response.json() as {
      sources?: Record<string, Omit<LiveDataResult<T>, "preview" | "nextRefreshAt">>;
      nextRefreshAt?: string | null;
    };
    const found = payload.sources?.[name];
    if (!found) return { rows: [], updatedAt: null, stale: true, stopped: true, preview: false, nextRefreshAt: null };
    const nextRefreshAt = found.stopped ? null : (typeof payload.nextRefreshAt === "string" ? payload.nextRefreshAt : null);
    return { ...found, preview: false, nextRefreshAt };
  } catch {
    return { rows: [], updatedAt: null, stale: true, stopped: false, preview: false, nextRefreshAt: new Date(Date.now() + LIVE_DATA_RETRY_MS).toISOString() };
  }
}
