import "server-only";
import { createHmac } from "node:crypto";

/** Tells Waka something happened in the Site. Waka posts it to the team's chat. Never throws. */
export async function notifyWaka(event: { type: string; summary: string; link?: string }) {
  const url = process.env.WAKA_EVENT_URL, secret = process.env.WAKA_EVENT_SECRET;
  if (!url || !secret) return false;
  const body = JSON.stringify(event);
  try {
    const response = await fetch(url, {
      method: "POST", body, signal: AbortSignal.timeout(8000),
      headers: { "content-type": "application/json", "x-waka-event-id": crypto.randomUUID(), "x-waka-signature": "sha256=" + createHmac("sha256", secret).update(body).digest("hex") },
    });
    if (!response.ok) console.error("Waka event failed", response.status);
    return response.ok;
  } catch (error) {
    console.error("Waka event failed", error instanceof Error ? error.name : "unknown");
    return false;
  }
}
