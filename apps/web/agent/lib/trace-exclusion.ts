import { db } from "@waka/db";
import { defineState } from "eve/context";
import { calls, deliveries, type CallObservation, type SessionView } from "eve/events";
import type { HookContext } from "eve/hooks";

type Env = Readonly<Record<string, string | undefined>>;

/** Connected services whose content stays out of full-content traces, from WAKA_TRACE_EXCLUDED_SERVICES. */
export function excludedServices(env: Env = process.env): string[] {
  const names = (env.WAKA_TRACE_EXCLUDED_SERVICES ?? "").split(",").map(name => name.trim().toLowerCase().replace(/[\s-]+/g, "_"));
  return [...new Set(names.filter(name => /^[a-z0-9_]+$/.test(name)))];
}

/**
 * Text that comes from using a service: its action IDs, or JSON that names it as the service. "gmail.com" and the host of
 * an email address or URL look like action IDs, but anyone can write those.
 */
export function serviceUse(services: string[]) {
  if (!services.length) return () => false;
  const name = `(?:${services.map(service => service.replaceAll("_", "[_-]")).join("|")})`;
  // Tool payloads are JSON inside JSON, so the quotes can carry any number of backslashes.
  // The lookbehind for a host follows the name, so it runs only where the name is.
  const action = `(?<![a-z0-9_-])${name}(?<!(?:@|://)[a-z0-9._-]{0,253})\\.(?!(?:com|net|org|io|app|dev|ai|co)\\b)[a-z0-9_]`;
  const pattern = new RegExp(`${action}|\\b(?:service|platform|provider)\\\\*"\\s*:\\s*\\\\*"${name}\\\\*"`, "i");
  return (text: string) => pattern.test(text);
}

/** Any mention of a service, also by its written name ("Google Drive" for google_drive). */
export function serviceMention(services: string[]) {
  if (!services.length) return () => false;
  const name = services.map(service => service.replaceAll("_", "[\\s_-]*")).join("|");
  const pattern = new RegExp(`(?<![a-z0-9])(?:${name})(?![a-z0-9])`, "i");
  return (text: string) => pattern.test(text);
}

/** Set for the rest of a session once it may contain a transcript or excluded service content. Eve saves it with the session. */
const excludedContent = defineState("waka.trace.excludedContent", () => false);

/** Set for the rest of a session once its team has an excluded service connected. Eve saves it with the session. */
const connectedTeam = defineState("waka.trace.connectedTeam", () => false);

export function excludeSessionContent() {
  excludedContent.update(() => true);
}

function read(state: { get(): boolean }): boolean | undefined {
  try {
    return state.get();
  } catch {
    return undefined;
  }
}

/** The session's mark, or undefined where no session state can be read. */
export const sessionExcluded = () => read(excludedContent);

/**
 * Whether the session's team had an excluded service connected, or undefined where no session state can be read. Unlike
 * sessionExcluded, a transcript or a mention of the service in a team without it does not count.
 */
export const teamExcluded = () => read(connectedTeam);

function excludeTeamSession() {
  connectedTeam.update(() => true);
  excludedContent.update(() => true);
}

// These carry content between sessions, and a session cannot read another one's mark.
const FROM_OTHER_SESSIONS = new Set(["use_browser", "read_other_chat"]);

async function teamConnected(services: string[], organizationId: unknown) {
  if (typeof organizationId !== "string" || !organizationId) return true;
  try {
    return !!await db.query.connection.findFirst({ where: { organizationId, provider: { in: services } }, columns: { id: true } });
  } catch {
    return true;
  }
}

type Session = Pick<HookContext["session"], "auth">;

/** Marks the session when one of these calls used or returned something of an excluded service. */
export async function markCalls(seen: (CallObservation | undefined)[], session: Session) {
  const services = excludedServices();
  if (!services.length || teamExcluded()) return;
  const mentioned = serviceMention(services);
  // The product manual names many services and returns none of their data.
  const checked = seen.filter(call => call?.name !== "manual");
  const named = checked.some(call => mentioned(JSON.stringify([call?.input, call?.output, call?.error])));
  // A value Eve saved apart from the event cannot be read here.
  const unread = checked.some(call => !call || call.kind === "agent" || FROM_OTHER_SESSIONS.has(call.name) || call.inputRef || call.outputRef);
  if (!named && !unread) return;
  if (await teamConnected(services, session.auth.current?.attributes.orgId)) excludeTeamSession();
  else if (named) excludeSessionContent();
}

/**
 * Marks a turn before its first model call: every turn of a team that has an excluded service connected, because memory,
 * Docs and files carry its data to other sessions without naming it, and a turn that starts with content of the service.
 * Earlier calls are checked again because Eve does not repeat a hook that a crash interrupted.
 */
export async function markTurnStart(view: SessionView, session: Session, turnId: string) {
  const services = excludedServices();
  if (!services.length || teamExcluded()) return;
  if (await teamConnected(services, session.auth.current?.attributes.orgId)) return excludeTeamSession();
  if (sessionExcluded()) return;
  const used = serviceUse(services);
  if (deliveries(view, { turnId }).some(({ parts }) => used(JSON.stringify(parts ?? [])))) excludeSessionContent();
  else await markCalls([...calls(view)], session);
}
