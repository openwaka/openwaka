"use client";

import { analyticsConfig } from "./config";
import { trackProductEvent } from "./product-client";
import { accessFailureReason } from "./access-reason";
import { sanitizeNextPath } from "../auth/post-auth-destination";

const RETURN_MARKER = "waka.auth.return-surface";
const MAX_HANDOFF_AGE_MS = 30 * 60_000;
const surfaces = ["chat", "channels", "invite", "join", "connector", "skills", "setup"] as const;
type SignInMethod = "email_code" | "password" | "aisa" | "google" | "slack" | "microsoft" | "apple";

export function signInStarted(method: SignInMethod, signUp = false) {
  const path = window.location.pathname;
  const entry_point = path.startsWith("/welcome/") ? "welcome" : path.startsWith("/join/") ? "join" : path.startsWith("/invite/") ? "invite" : "login";
  if (analyticsConfig(process.env.NEXT_PUBLIC_POSTHOG_KEY, process.env.NEXT_PUBLIC_POSTHOG_HOST)) {
    try {
      const next = entry_point === "login" ? sanitizeNextPath(new URLSearchParams(window.location.search).get("next")) ?? "/chat" : path;
      sessionStorage.setItem(RETURN_MARKER, JSON.stringify([surface(next), Date.now(), method]));
    } catch { /* Storage is optional. */ }
  }
  trackProductEvent("waka_sign_in_started", { method, entry_point, intent: signUp ? "sign_up" : "sign_in" });
}

export function signInFailed(method: SignInMethod, stage: "submit" | "request_code" | "verify_code" | "callback", error: unknown) {
  trackProductEvent("waka_sign_in_failed", { method, stage, reason: accessFailureReason(error) });
}

function surface(path: string) {
  const url = new URL(path, window.location.origin);
  if (url.pathname === "/chat" && url.searchParams.get("prompt")) return "chat_prompt";
  const segment = url.pathname.split("/")[1];
  return surfaces.find(value => value === segment) ?? "other";
}

/** Ignore error URLs opened directly or reloaded after a callback was already recorded. */
export function reportSocialCallbackError(method: "google" | "aisa" | "slack" | "microsoft" | "apple", error: string) {
  try {
    const [, time, startedMethod] = JSON.parse(sessionStorage.getItem(RETURN_MARKER) ?? "[]");
    if (method !== startedMethod) return;
    sessionStorage.removeItem(RETURN_MARKER);
    if (typeof time === "number" && Date.now() - time <= MAX_HANDOFF_AGE_MS) signInFailed(method, "callback", { code: error });
  } catch { /* Storage is optional. */ }
}

/** The marker has only the requested surface, start time and method. Consume it once on arrival. */
export function reportReturnSurface(path: string, orgId?: string | null) {
  try {
    const stored = sessionStorage.getItem(RETURN_MARKER);
    if (!stored) return;
    sessionStorage.removeItem(RETURN_MARKER);
    const [intended, time] = JSON.parse(stored);
    if (!(surfaces.includes(intended) || intended === "chat_prompt" || intended === "other")) return;
    if (typeof time !== "number" || Date.now() - time > MAX_HANDOFF_AGE_MS) return;
    const actual = surface(path);
    trackProductEvent("waka_setup_destination_reached", {
      org_id: orgId, intended_surface: intended, actual_surface: actual,
      restored: intended === "other" || actual === "other" ? undefined : intended === actual,
    });
  } catch { /* Storage is optional. */ }
}
