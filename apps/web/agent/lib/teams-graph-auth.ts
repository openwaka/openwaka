import { createHash } from "node:crypto";
import { readTeamsGraphSettings } from "../../lib/teams-config";
import { certificateToken } from "./teams-file-auth";

const tokens = new Map<string, { expires: number; value: Promise<string> }>();
const cooldown = new Map<string, number>();

export function graphThrottled(tenant: string, response?: Response) {
  const now = Date.now();
  if (response?.status === 429) {
    const raw = response.headers.get("retry-after");
    const seconds = Number(raw) || (raw && (Date.parse(raw) - now) / 1000) || 60;
    if (cooldown.size >= 512) cooldown.delete(cooldown.keys().next().value!);
    cooldown.set(tenant, now + Math.max(1, seconds) * 1000);
  }
  return (cooldown.get(tenant) ?? 0) > now;
}

export async function graphToken(tenant: string, fresh = false) {
  const settings = readTeamsGraphSettings();
  if (!settings || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(tenant) || graphThrottled(tenant)) {
    throw new Error("Teams file reading unavailable");
  }
  const { appId, certificate, privateKey } = settings;
  const key = createHash("sha256").update(JSON.stringify([tenant, appId, certificate, privateKey])).digest("hex");
  const cached = tokens.get(key);
  const now = Date.now();
  if (!fresh && cached && cached.expires > now) return cached.value;
  const endpoint = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`;
  const entry = {
    expires: now + 5000,
    value: certificateToken(endpoint, "https://graph.microsoft.com/.default", appId, certificate, privateKey, AbortSignal.timeout(5000))
      .then(({ value, lifetime }) => {
        entry.expires = now + Math.min(3600, lifetime - 120) * 1000;
        return value;
      }).catch(() => {
        if (tokens.get(key) === entry) tokens.delete(key);
        throw new Error("Teams file authentication failed");
      }),
  };
  if (tokens.size >= 512) tokens.delete(tokens.keys().next().value!);
  tokens.set(key, entry);
  return entry.value;
}
