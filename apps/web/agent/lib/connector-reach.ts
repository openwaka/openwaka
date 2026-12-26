import type { OomolProjectClient } from "@waka/connector-client";
import { db, readConnectionToolPolicy, type ConnectionAccount } from "@waka/db";
import { isPlaceholderEmail } from "@waka/db/placeholder-email";
import freeEmailDomains from "free-email-domains";

import { deliveryKind, words } from "./connector-approval";
import { addresses, recipient } from "./connector-approval-copy";
import { record } from "./tool-support";

// The last four are missing from the list.
const publicMail = new Set([...freeEmailDomains, "hey.com", "mailbox.org", "vip.163.com", "privaterelay.appleid.com"]);

export async function teamEmails(organizationId: string, userId: string) {
  const members = await db.query.member.findMany({ where: { organizationId }, columns: { userId: true },
    with: { user: { columns: { email: true, emailVerified: true } } } });
  const team = new Set(members.map(member => member.user.email.toLowerCase()));
  const actor = members.find(member => member.userId === userId)?.user;
  return { team, company: actor?.email.toLowerCase().split("@")[1], verified: actor?.emailVerified && !isPlaceholderEmail(actor.email) };
}

/** Someone in the team, or at the company's own domain as the requester's confirmed address shows it. */
export function isColleague({ team, company, verified }: Awaited<ReturnType<typeof teamEmails>>, email: string) {
  const domain = email.split("@")[1];
  return team.has(email) || Boolean(verified && domain && company === domain && !publicMail.has(domain));
}

// Only routing fields count. Never infer recipients from names, prose, sender addresses or a thread ID.
const target = /^(?:(?:to|cc|bcc|recipient|receiver|receive|destination|target|user|member|person|contact|phone|mobile|room|space|conversation|channel|chat|guest|attendee|invitee|participant)s?(?: (?:e ?mail|address|number|id|uuid|name|user|recipient)s?)?|e ?mails?|e ?mail addresses|e ?mail address|numbers?)$/;
export function recipients(input: Record<string, unknown>, reply = false) {
  const result: string[] = [];
  let primary = false;
  function visit(value: unknown, addressed = false, copy = false) {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, addressed, copy);
    } else if (value && typeof value === "object") {
      const before = result.length;
      for (const [key, child] of Object.entries(value)) {
        const field = words(key.replace(/^(B?CC)(?=[A-Z])/, "$1 "));
        if (/^(?:from|sender|reply to|organizer)$/.test(field)) continue;
        const person = recipient.test(field) || target.test(field) || /\brecipients?$/.test(field) || (addressed && /^(?:address|id|value|identifier value)$/.test(field));
        visit(child, person, copy || /^b?cc\b/.test(field));
      }
      if (addressed && result.length === before) result.push("");
    } else if (addressed && value != null && typeof value !== "boolean") {
      const parts = addresses(String(value));
      if (!copy && parts.length) primary = true;
      result.push(...parts);
    }
  }
  visit(input);
  // A CC does not identify the person whose message is being answered.
  if (reply && !primary && result.length) result.push("");
  return result;
}

/**
 * Addresses in fields that do not look like recipients. A custom tool can name its fields freely. Prose is not an address.
 * They only add doubt: the field may hold the sender, so a colleague's address here never proves who receives the action.
 */
function strayAddresses(input: Record<string, unknown>, known: string[]) {
  const found: string[] = [];
  function visit(value: unknown) {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) if (!/^(?:from|sender|reply to|organizer|calendar id)$/.test(words(key))) visit(child);
    } else if (typeof value === "string") {
      const parts = addresses(value);
      if (parts.length && parts.every(part => /^(?:[^@<>]*<[^\s@<>]+@[^\s@<>]+>|[^\s@<>]+@[^\s@<>]+)$/.test(part.trim()))) found.push(...parts);
    }
  }
  visit(input);
  return found.filter(address => !known.includes(address));
}

export type SlackLookup = { account: ConnectionAccount; project: Pick<OomolProjectClient, "execute">; signal: AbortSignal };

// The connector returns its own camelCase fields, not Slack's raw ones.
async function slackReach(id: string, orgId: string, lookup: SlackLookup): Promise<"inside" | "outside" | "unknown"> {
  const { account: { id: accountId, provider, connectedAccountId, providerConfigId, subjectId }, project, signal } = lookup;
  if (!connectedAccountId || !providerConfigId || !/^[CDGUW][A-Z0-9]+$/.test(id)) return "unknown";
  const user = /^[UW]/.test(id);
  const actionId = provider + (user ? ".get_user" : ".get_conversation");
  const policy = await readConnectionToolPolicy(accountId, actionId);
  if (policy && policy !== "auto") return "unknown";
  const result = record(await project.execute({ actionId, connectedAccountId, providerConfigId, userId: subjectId,
    input: user ? { userId: id } : { channelId: id } }, { signal }));
  const info = record(user ? result?.user : result?.conversation);
  if (!info || info[user ? "userId" : "channelId"] !== id) return "unknown";
  if (!user && info.type === "im") return typeof info.userId === "string" && /^[UW]/.test(info.userId) ? slackReach(info.userId, orgId, lookup) : "unknown";
  if (user ? info.isRestricted || info.isUltraRestricted : info.isShared || info.isExtShared) return "outside";
  const workspace = await db.query.slackConnection.findFirst({ where: { organizationId: orgId }, columns: { slackTeamId: true } });
  const home = user ? info.teamId : info.contextTeamId;
  if (!workspace || !home) return "unknown";
  if (home !== workspace.slackTeamId) return "outside";
  const known = user ? info.isRestricted === false && !info.isDeleted && !info.isBot && !info.isAppUser
    : info.isShared === false && info.isExtShared === false && (info.type === "public_channel" || info.type === "private_channel");
  return known ? "inside" : "unknown";
}

export async function connectorReach(action: Record<string, unknown>, id: string, input: Record<string, unknown>,
  orgId: string, userId: string, lookup?: SlackLookup) {
  const kind = deliveryKind(action, id, input);
  const slack = action.service === "slack" || action.service === "slackbot";
  const named = recipients(input, kind === "reply");
  const targets = slack || kind === "none" ? named : [...named, ...strayAddresses(input, named)];
  const mail = !slack && targets.some(value => value.includes("@")) ? await teamEmails(orgId, userId) : null;
  const count = { inside: 0, outside: 0, unknown: 0 };
  for (const [index, value] of targets.entries()) {
    if (slack) {
      const who = lookup && targets.length === 1 ? await slackReach(value, orgId, lookup).catch(() => "unknown" as const) : "unknown";
      count[who]++;
      continue;
    }
    const address = /^(?:[^@<>]*<([^<>]+)>|([^<>]+))$/.exec(value);
    const email = (address?.[1] ?? address?.[2] ?? "").trim().toLowerCase();
    const domain = /^[^\s@,;]+@([^\s@,;]+)$/.exec(email)?.[1];
    if (!mail || !domain || isPlaceholderEmail(email)) count.unknown++;
    else if (isColleague(mail, email)) count.inside += index < named.length ? 1 : 0;
    else count.outside++;
  }
  const reach = count.outside ? "outside" : count.unknown ? "unknown" : count.inside ? "inside" : kind === "none" ? "none" : "unknown";
  const channel = slack && /^[CDG]/.test(targets[0] ?? "");
  const text = [
    count.inside && (channel ? "1 internal Slack channel" : count.inside === 1 ? "1 colleague" : count.inside + " colleagues"),
    count.outside && (channel ? "1 Slack channel shared outside the company" : count.outside === 1 ? "1 person outside the company" : count.outside + " people outside the company"),
    count.unknown && count.unknown + " unverified",
  ].filter(Boolean).join(", ") || (kind === "comment" ? "who can see it is not known" : kind === "none" ? "no named recipients" : "unknown recipients");
  const total = count.inside + count.outside + count.unknown;
  return { reach, text, count: total, comment: kind === "comment" && !total } as const;
}
