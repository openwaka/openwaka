import { createHash, randomUUID } from "node:crypto";
import { db, requireRow, tables, transaction, type Database } from "@waka/db";
import { and, eq, gt, sql } from "drizzle-orm";
import type { TeamsHandle, TeamsInvokeActivity, TeamsMessageActivity } from "eve/channels/teams";
import { z } from "zod";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { isPlaceholderEmail } from "../../lib/auth/placeholder-email";
import { recordHumanActivity } from "../../lib/proactive-updates";
import { acceptLanguageLocale, isLocale, type Locale } from "../../lib/locale";
import { withOrg } from "../../lib/org-link";
import { teamAdminNames, teamsAccess } from "../../lib/teams-access";
import { teamsAiNotice } from "../../lib/teams-ai";
import { readTeamsSettings, teamsEnabled, teamsExternalEnabled, teamsOpenToNewTeams } from "../../lib/teams-config";
import { channelMembers, teamsMessageReferences, teamsVerificationDeadline } from "./teams-channel-members";
import { claimNotice } from "./notice-limit";
import { goalCopy } from "./teams-approval-card";
import { teamsRetryCheck } from "./teams-directory";
import { withPrivateChatLink } from "./teams-private-chat";
import { teamsChannelHost, followsTeamsThread, isTeamsShared, markTeamsShared, noteTeamsActivity, rememberTeamsMessage, reviseTeamsMessage, setTeamsFollow, teamsFollowEnabled, teamsChannelContext, teamsSharedChannel, type TeamsRoom } from "./teams-history";

const identifier = z.string().min(1).refine(value => value.trim() === value);
const profile = z.object({
  id: identifier, tenantId: identifier, aadObjectId: identifier,
  role: z.string().nullish(), userRole: z.string().nullish(), name: z.string().nullish(),
  email: z.string().nullish(), userPrincipalName: z.string().nullish(),
});
export type Profile = z.infer<typeof profile>;

const refusal = {
  en: "I can’t verify access to this team. Please ask a team admin.",
  zh: "我无法确认你有权使用这个团队，请联系团队管理员。",
  "pt-BR": "Não consegui confirmar seu acesso à equipe. Fale com um administrador.",
  de: "Ich konnte Ihren Teamzugriff nicht bestätigen. Wenden Sie sich an einen Teamadministrator.",
};

// Sent only to verified people in this organization. An external room gets the general refusal, without names.
const restricted = {
  en: { ask: (names: string) => `Your Setall admin limits who can use Setall in Teams. To get access, ask ${names}.`, admin: "a Setall team admin", or: " or ", settings: "Admins can add people here" },
  zh: { ask: (names: string) => `Setall 团队管理员限制了可以在 Teams 中使用 Setall 的人。如需使用，请联系${names}。`, admin: " Setall 团队管理员", or: " 或 ", settings: "管理员在这里添加成员" },
  "pt-BR": { ask: (names: string) => `O administrador da Setall limitou quem pode usar a Setall no Teams. Para ter acesso, fale com ${names}.`, admin: "um administrador da equipe Setall", or: " ou ", settings: "Administradores adicionam pessoas aqui" },
  de: { ask: (names: string) => `Ihr Setall-Admin legt fest, wer Setall in Teams nutzen darf. Wenden Sie sich für den Zugriff an ${names}.`, admin: "einen Setall-Teamadmin", or: " oder ", settings: "Admins fügen Personen hier hinzu" },
};

// Outsiders read it too, so it only says what they can see for themselves.
const external = {
  en: { textOnly: "People from outside your organization are in this conversation, so I can only answer written questions here. Let’s continue in our private chat.", closed: "People from outside your organization are in this conversation, so I can’t answer here. Let’s continue in our private chat." },
  zh: { textOnly: "这个会话里有外部人员，我在这里只能回答文字提问。请到私聊继续。", closed: "这个会话里有外部人员，我不能在这里回答。请到私聊继续。" },
  "pt-BR": { textOnly: "Há pessoas de fora da sua organização nesta conversa, então aqui só respondo a perguntas em texto. Vamos continuar na nossa conversa privada.", closed: "Há pessoas de fora da sua organização nesta conversa, então não posso responder aqui. Vamos continuar na nossa conversa privada." },
  de: { textOnly: "In dieser Unterhaltung sind Personen von außerhalb Ihrer Organisation. Ich beantworte hier deshalb nur schriftliche Fragen. Lassen Sie uns im privaten Chat weitermachen.", closed: "In dieser Unterhaltung sind Personen von außerhalb Ihrer Organisation. Ich kann hier deshalb nicht antworten. Lassen Sie uns im privaten Chat weitermachen." },
};

const expired = {
  en: "This card was already handled or has expired. If you still need it, ask me again.",
  zh: "这张卡片已处理或已过期。如果还需要，请再跟我说一次。",
  "pt-BR": "Este cartão já foi respondido ou expirou. Se ainda precisar, peça de novo.",
  de: "Diese Karte wurde bereits beantwortet oder ist abgelaufen. Falls Sie sie noch brauchen, fragen Sie mich noch einmal.",
};

const requesterOnly = {
  en: (name: string) => `Only ${name} can answer this card.`,
  zh: (name: string) => `这张卡片只有 ${name} 能处理。`,
  "pt-BR": (name: string) => `Só ${name} pode responder a este cartão.`,
  de: (name: string) => `Nur ${name} kann diese Karte beantworten.`,
};

// Anonymous participants may lack Entra identifiers. They must still have a
// stable Connector id and explicit external evidence to enter a review audience.
// Connector roster entries may use objectId for the Entra identity.
const participant = profile.extend({
  tenantId: identifier.nullish(), aadObjectId: identifier.nullish(), objectId: identifier.nullish(),
}).refine(person => !person.aadObjectId || !person.objectId || person.aadObjectId === person.objectId)
  .transform(({ objectId, ...person }) => ({ ...person, aadObjectId: person.aadObjectId ?? objectId }));
type Participant = z.infer<typeof participant>;

function kind(person: Participant, tenant: string) {
  const roles = [person.role, person.userRole].map(value => value?.trim().toLowerCase()).filter((value): value is string => !!value);
  if (roles.includes("bot")) return null;
  if ((!person.aadObjectId || !person.tenantId) && !roles.includes("anonymous")) return null;
  if (roles.some(role => role === "guest" || role === "external" || role === "anonymous") ||
      /#ext#/i.test(person.userPrincipalName ?? "") || /#ext#/i.test(person.email ?? "") ||
      (person.tenantId && person.tenantId !== tenant)) return "external";
  if (person.tenantId !== tenant || !person.aadObjectId ||
      roles.some(role => !["user", "member", "owner", "admin"].includes(role))) return null;
  return person.userRole?.trim() || person.userPrincipalName?.trim() ? "internal" : null;
}

async function readMembers(target: TeamsHandle, room: string, resource: string) {
  // Eve's public method requires a body argument, but Connector GET must omit it.
  const path = "/v3/conversations/" + encodeURIComponent(room) + "/" + resource;
  const response = await target.request(path, undefined!, { method: "GET" });
  return response.ok ? response.body : null;
}

const connectorPage = z.object({ members: z.array(z.unknown()), continuationToken: z.string().nullish() });

async function channelConnectorRoster(target: TeamsHandle, room: string, signal: AbortSignal) {
  const roster: unknown[] = [];
  const seen = new Set<string>();
  const query = new URLSearchParams({ pageSize: "200" });
  while (seen.size < 100 && !signal.aborted) {
    const page = connectorPage.safeParse(await readMembers(target, room, "pagedmembers?" + query));
    if (!page.success || signal.aborted) return null;
    for (const member of page.data.members) roster.push(member);
    const next = page.data.continuationToken;
    if (!next) return roster;
    if (seen.has(next)) return null;
    seen.add(next);
    query.set("continuationToken", next);
  }
  return null;
}

export const teamsMembership = { channelMembers };

function directoryKey(tenant: string, user: string) {
  return JSON.stringify([tenant.toLowerCase(), user.toLowerCase()]);
}

function unverifiableChannel(reason: "host_unavailable" | "count_mismatch" | "identity_mismatch" | "role_mismatch") {
  console.warn("Teams channel verification failed", { reason });
  return null;
}

async function audience(target: TeamsHandle, room: TeamsRoom, tenant: string, botId: string,
  scope: "channel" | "groupChat", raw?: unknown, signal?: AbortSignal) {
  const channel = scope === "channel";
  const deadline = channel ? signal ?? teamsVerificationDeadline() : undefined;
  const roster = deadline ? await channelConnectorRoster(target, room.room, deadline) : await readMembers(target, room.room, "members");
  if (!Array.isArray(roster)) return null;
  const parsed = z.array(participant).safeParse(roster.filter(person => person?.id !== botId));
  if (!parsed.success || !parsed.data.length) return null;
  // Connector supplies conversation identities. Graph independently includes indirect channel members.
  // Do not expose contacts, start a turn or send a draft when either list is incomplete.
  const host = channel ? await teamsChannelHost(room, raw) : null;
  if (channel && !host) return unverifiableChannel("host_unavailable");
  const members = host ? await teamsMembership.channelMembers(tenant, host, room.room, deadline).catch(() => null) : null;
  if (channel && !members) return null;
  if (members && members.length !== parsed.data.length) return unverifiableChannel("count_mismatch");
  const graph = new Map(members?.map(member => [directoryKey(member.tenantId, member.aadObjectId), member]));
  const internal: Profile[] = [];
  const ids = new Set<string>();
  const directoryIds = new Set<string>();
  const identities: string[] = [];
  for (const person of parsed.data) {
    const type = kind(person, tenant);
    const directoryId = person.tenantId && person.aadObjectId && directoryKey(person.tenantId, person.aadObjectId);
    if (!type || ids.has(person.id) || (directoryId && directoryIds.has(directoryId))) return null;
    if (channel) {
      const entry = directoryId && graph.get(directoryId);
      if (!entry) return unverifiableChannel("identity_mismatch");
      const outside = entry.tenantId.toLowerCase() !== tenant.toLowerCase() || entry.roles.includes("guest");
      if (outside !== (type === "external")) return unverifiableChannel("role_mismatch");
    }
    ids.add(person.id);
    if (directoryId) directoryIds.add(directoryId);
    if (type === "internal") internal.push(profile.parse(person));
    identities.push(JSON.stringify([person.id, person.tenantId, person.aadObjectId, type, person.userRole, person.role,
      person.email?.toLowerCase(), person.userPrincipalName?.toLowerCase()]));
  }
  const shared = await isTeamsShared(room);
  const fingerprint = (shared || internal.length !== identities.length)
    ? createHash("sha256").update(JSON.stringify([shared, identities.sort()])).digest("hex") : null;
  return { internal, fingerprint, host };
}

export async function installedRoom(tenant: string, room: string) {
  const link = await db.query.teamsConnection.findFirst({
    where: { teamsTenantId: tenant }, columns: { id: true, organizationId: true },
  });
  return link && { room, orgId: link.organizationId, connectionId: link.id };
}

/** A room is eligible only when every human in its current roster is verifiably internal. */
export async function teamsRoster(target: TeamsHandle, room: string, tenant: string, botId: string, signal?: AbortSignal) {
  const link = await installedRoom(tenant, room);
  const scope = target.conversationType;
  if (scope !== "channel" && scope !== "groupChat") return null;
  const result = link && await audience(target, link, tenant, botId, scope, undefined, signal);
  return result && !result.fingerprint ? result.internal : null;
}

type SenderActivity = Pick<TeamsMessageActivity, "conversation" | "scope" | "from" | "recipient"> &
  Partial<Pick<TeamsMessageActivity, "raw">>;

async function senderProfile(target: TeamsHandle, room: string, tenant: string, from: SenderActivity["from"]) {
  if (!room || !from.id || !from.aadObjectId) return null;
  const result = profile.safeParse(await readMembers(target, room, "members/" + encodeURIComponent(from.id)));
  return result.success && result.data.id === from.id && result.data.aadObjectId === from.aadObjectId &&
    kind(result.data, tenant) === "internal" ? result.data : null;
}

const inboundAccount = z.object({
  tenantId: z.string().optional(), role: z.string().optional(), userRole: z.string().optional(),
});

function outsideRole(from: z.infer<typeof inboundAccount>) {
  return [from.role, from.userRole].some(role => role && /^(bot|anonymous|guest|external)$/i.test(role.trim()));
}

async function verifySender(activity: SenderActivity, target: TeamsHandle, tenant: string, room: TeamsRoom, signal?: AbortSignal) {
  const from = inboundAccount.safeParse(activity.raw?.from ?? activity.from);
  if (!from.success || (from.data.tenantId !== undefined && from.data.tenantId !== tenant) || outsideRole(from.data)) return null;
  const person = await senderProfile(target, room.room, tenant, activity.from);
  if (!person) return null;
  if (activity.scope === "personal") return { person, fingerprint: null, roster: [], host: null };
  if (activity.scope !== "channel" && activity.scope !== "groupChat") return null;
  const result = await audience(target, room, tenant, activity.recipient.id, activity.scope, activity.raw, signal);
  if (!result?.internal.some(p => p.id === person.id && p.aadObjectId === person.aadObjectId)) return null;
  return { person, fingerprint: result.fingerprint, roster: result.internal, host: result.host };
}

async function internalSender(activity: SenderActivity, target: TeamsHandle, tenant: string, installation?: string, signal?: AbortSignal) {
  const room = await installedRoom(tenant, activity.conversation.id.split(";messageid=")[0]!);
  if (!room || (installation && room.connectionId !== installation)) return null;
  if (teamsSharedChannel(activity.raw)) {
    await markTeamsShared(room);
    return null;
  }
  const result = await verifySender(activity, target, tenant, room, signal);
  return result && !result.fingerprint ? { ...result, connectionId: room.connectionId } : null;
}

export async function teamsSender(activity: SenderActivity, target: TeamsHandle, tenant: string) {
  return (await internalSender(activity, target, tenant))?.person ?? null;
}

export async function teamsExternalFingerprint(target: TeamsHandle, room: string, tenant: string, botId: string,
  from: { id: string; aadObjectId: string }, installation: string, orgId: string, userId: string, signal?: AbortSignal): Promise<string | null> {
  const scope = target.conversationType;
  if (scope !== "channel" && scope !== "groupChat") return null;
  const result = await verifySender({ from, scope, conversation: { id: room }, recipient: { id: botId } },
    target, tenant, { room, orgId, connectionId: installation }, signal).catch(() => null);
  if (!result?.fingerprint) return null;
  const [link, member] = await Promise.all([
    db.query.teamsConnection.findFirst({ where: { id: installation, organizationId: orgId, teamsTenantId: tenant, botId }, columns: { id: true } }),
    db.query.member.findFirst({ where: { userId, organizationId: orgId }, columns: { id: true },
      with: { user: teamsUserColumns } }),
  ]);
  return link && member && teamsProfileMatchesUser(result.person, member.user) &&
    await teamsPersonAllowed(installation, result.person) ? result.fingerprint : null;
}

const microsoft = "microsoft";

/** What `teamsProfileMatchesUser` reads. */
export const teamsUserColumns = {
  columns: { email: true, emailVerified: true },
  with: { accounts: { where: { providerId: microsoft }, columns: { accountId: true } } },
} as const;

/** The `accountId` of a person who signs in with Microsoft: the organization and the person's object ID in it. */
export function microsoftAccountId(tenant: string, directoryId: string) {
  return tenant.toLowerCase() + ":" + directoryId.toLowerCase();
}

export function teamsProfileMatchesUser(person: Profile, user: { email: string; emailVerified: boolean; accounts: { accountId: string }[] }) {
  const email = person.email?.trim().toLowerCase();
  return user.email === directoryEmail(person.tenantId, person.aadObjectId) ||
    user.accounts.some(({ accountId }) => accountId === microsoftAccountId(person.tenantId, person.aadObjectId)) ||
    (user.emailVerified && !!email && user.email.toLowerCase() === email && email === person.userPrincipalName?.trim().toLowerCase());
}

/** The access lists never apply to team admins, so an admin cannot lock themselves or another admin out. */
async function personAccess(connectionId: string, person: Profile) {
  const access = await teamsAccess(connectionId, person);
  if (access === "open" || access === "listed") return access;
  const admins = await db.query.member.findMany({
    where: { role: "admin", organization: { teamsConnection: { id: connectionId } } },
    columns: {}, with: { user: teamsUserColumns },
  });
  return admins.some(({ user }) => teamsProfileMatchesUser(person, user)) ? "open" : access;
}

export async function teamsPersonAllowed(connectionId: string, person: Profile) {
  return ["open", "listed"].includes(await personAccess(connectionId, person));
}

export async function currentTeamsRoster(
  activity: Parameters<typeof teamsSender>[0], target: TeamsHandle,
  id: { teamsTenantId: string; userId: string; teamsConnectionId?: string }, signal?: AbortSignal,
) {
  const verified = await internalSender(activity, target, id.teamsTenantId, id.teamsConnectionId, signal).catch(() => null);
  if (!verified) return null;
  const user = await db.query.user.findFirst({ where: { id: id.userId }, ...teamsUserColumns });
  return user && teamsProfileMatchesUser(verified.person, user) &&
    await teamsPersonAllowed(verified.connectionId, verified.person) ? verified.roster : null;
}

export async function currentTeamsSender(...args: Parameters<typeof currentTeamsRoster>) {
  return (await currentTeamsRoster(...args)) !== null;
}

/** The address of a Teams-only account. It names one person in one organization, whatever their profile says. */
export function directoryEmail(tenant: string, directoryId: string) {
  return createHash("sha256").update(JSON.stringify([tenant, directoryId])).digest("hex") + "@teams.invalid";
}

/** Which of these addresses were removed from the team or left it. */
export async function teamsBlocks(database: Pick<Database, "query">, organizationId: string, addresses: (string | null | undefined)[]) {
  const rows = await database.query.slackAutoJoinBlock.findMany({
    where: { organizationId, email: { in: addresses.filter(address => !!address).map(address => address!.toLowerCase()) } },
    columns: { email: true },
  });
  return rows.map(row => row.email);
}

/**
 * Once an Entra identity has a console membership, never auto-create a second one after removal or a profile rename.
 * Explicit readmission still matches the console account.
 */
export async function reserveTeamsIdentity(tx: Database, organizationId: string, placeholder: string) {
  await tx.insert(tables.slackAutoJoinBlock).values({ organizationId, email: placeholder }).onConflictDoNothing();
}

/** Without `enroll`, someone a first message would add to the team is `joinable`. */
async function resolveMember(link: typeof tables.teamsConnection.$inferSelect, person: Profile, botId: string, serviceUrl: string, enroll: boolean, listed: boolean) {
  const { organizationId, teamsTenantId } = link;
  const placeholder = directoryEmail(teamsTenantId, person.aadObjectId);
  const email = person.email?.trim().toLowerCase();
  const upn = person.userPrincipalName?.trim().toLowerCase();
  if (isPlaceholderEmail(email) || isPlaceholderEmail(upn)) return null;

  return transaction(async tx => {
    const c = tables.teamsConnection;
    const [current] = await tx.select().from(c).where(eq(c.id, link.id)).for("update");
    if (!current || (current.botId && current.botId !== botId)) return null;

    const blocked = await teamsBlocks(tx, organizationId, [placeholder, email, upn]);
    if (blocked.some(entry => entry !== placeholder)) return null;
    const admitted = async (member: { id: string; userId: string }) => {
      if (current.serviceUrl !== serviceUrl || current.botId !== botId) {
        await tx.update(c).set({ botId, serviceUrl }).where(eq(c.id, link.id));
      }
      return member;
    };

    const columns = { id: true, userId: true } as const;
    // A person who signed in with Microsoft is the same person here, even when their addresses differ.
    const linked = await tx.query.member.findFirst({
      where: { organizationId, user: { accounts: { providerId: microsoft, accountId: microsoftAccountId(teamsTenantId, person.aadObjectId) } } },
      columns, with: { user: { columns: { email: true } } },
    });
    if (linked) {
      // Removal records the account's own address. Reserve the directory identity too, so a renamed profile cannot rejoin.
      if (linked.user.email !== placeholder) await reserveTeamsIdentity(tx, organizationId, placeholder);
      return admitted({ id: linked.id, userId: linked.userId });
    }
    // Never promote an unverified or alternate contact address to a console identity.
    if (email && upn === email) {
      const matches = await tx.query.member.findMany({
        where: { organizationId, user: { emailVerified: true, email: { ilike: email.replace(/[\\%_]/g, "\\$&") } } },
        columns, limit: 2,
      });
      if (matches.length > 1) return null;
      if (matches.length === 1) {
        await reserveTeamsIdentity(tx, organizationId, placeholder);
        return admitted(matches[0]!);
      }
    }
    if (blocked.length) return null;
    const existing = await tx.query.member.findFirst({ where: { organizationId, user: { email: placeholder } }, columns });
    if (existing) return admitted(existing);
    // Read the locked installation, not the snapshot from before the directory calls.
    if (!(current.allowAutoJoin || listed)) return null;
    if (!enroll) return "joinable" as const;
    await tx.insert(tables.user).values({
      id: randomUUID(), email: placeholder, emailVerified: false, name: person.name?.trim() || "Teams user",
    }).onConflictDoNothing({ target: tables.user.email });
    const user = await tx.query.user.findFirst({ where: { email: placeholder }, columns: { id: true } }).then(requireRow);
    const [member] = await tx.insert(tables.member).values({
      id: randomUUID(), userId: user.id, organizationId, role: "member",
    }).returning({ id: tables.member.id, userId: tables.member.userId });
    return admitted(requireRow(member));
  });
}

/** Whether a verified internal installer could use Waka: they are a member, or their first message would make them one. */
export async function teamsInstallerAccess(activity: SenderActivity & { serviceUrl: string }, target: TeamsHandle, tenant: string) {
  const person = await teamsSender(activity, target, tenant);
  const link = person && await db.query.teamsConnection.findFirst({ where: { teamsTenantId: tenant } });
  if (!link) return null;
  const access = await personAccess(link.id, person);
  return (access === "open" || access === "listed") &&
    await resolveMember(link, person, activity.recipient.id, activity.serviceUrl, false, access === "listed") ? "allowed" as const : "refused" as const;
}

/** Limits public notices to one in 10 minutes for each key. */
const claimRefusal = (...key: (string | null | undefined)[]) => claimNotice("openwaka:teams-refusal", 10, ...key);

type Click = TeamsMessageActivity | TeamsInvokeActivity;

/** One line where the card is, for a click that did nothing. Only for a verified person, and never in a room with outsiders. */
async function answerClick(activity: Click, target: TeamsHandle, reason: "card" | "requester" | "paused" | "ended", text: string) {
  const { tenantId, conversation, replyToId } = activity;
  if ((activity.scope === "personal" && conversation.isGroup) || !tenantId || target.conversationId !== conversation.id) return;
  const verified = async () => !!await teamsSender(activity, target, tenantId).catch(() => null);
  if (!await verified() || !await claimRefusal(tenantId, conversation.id, reason, replyToId)) return;
  await teamsRetryCheck.run(verified, () => target.sendActivity({ textFormat: "plain", text }))
    .catch(() => console.warn("Could not answer a click on a Teams card"));
}

/** Answers a click on a card that no longer has a record. It repeats nothing from the card. */
export async function noteExpiredCard(activity: Click, target: TeamsHandle) {
  const { locale } = activity.raw;
  await answerClick(activity, target, "card", expired[acceptLanguageLocale(typeof locale === "string" ? locale : null) ?? "en"]);
}

/** Answers a click by someone else on a card in a room. The card names the requester too. */
export async function noteRequesterCard(activity: Click, target: TeamsHandle, { requester, locale }: { requester: string; locale: Locale }) {
  await answerClick(activity, target, "requester", requesterOnly[locale](requester));
}

/** Answers a click on the card of a goal that takes no answer now. */
export async function noteGoalCard(activity: Click, target: TeamsHandle, { goal, locale }: { goal: "paused" | "ended"; locale: Locale }) {
  await answerClick(activity, target, goal, goalCopy[locale][goal]);
}

const unlinked = {
  en: {
    welcome: "Hi, I’m Setall, your AI coworker. In Microsoft Teams I can:\n1. Summarize documents and draft replies.\n2. Turn a discussion into action items.\n3. Send reminders and reports on schedule.",
    reply: "Hi, I’m Setall. Your Microsoft organization isn’t connected to Setall yet.",
    setup: (url: string) => `To set it up, a Microsoft Teams or Global admin can sign up or sign in here: ${url}\n\nNot an admin? Send them this link.`,
  },
  zh: {
    welcome: "你好，我是 Setall，你的 AI 同事。在 Microsoft Teams 里，我可以：\n1. 总结文档、起草回复。\n2. 把讨论整理成待办事项。\n3. 按时发送提醒和报告。",
    reply: "你好，我是 Setall。你的 Microsoft 组织还没有连接 Setall。",
    setup: (url: string) => `使用前，请由 Microsoft Teams 管理员或全局管理员在这里注册或登录并完成设置：${url}\n\n如果你不是管理员，请把链接转给管理员。`,
  },
  "pt-BR": {
    welcome: "Olá, sou a Setall, sua colega de trabalho com IA. No Microsoft Teams, eu posso:\n1. Resumir documentos e redigir respostas.\n2. Transformar uma conversa em próximos passos.\n3. Enviar lembretes e relatórios na hora marcada.",
    reply: "Olá, sou a Setall. Sua organização da Microsoft ainda não está conectada à Setall.",
    setup: (url: string) => `Para configurar, um administrador do Microsoft Teams ou administrador global pode criar uma conta ou entrar aqui: ${url}\n\nNão é administrador? Envie este link a quem administra.`,
  },
  de: {
    welcome: "Hallo, ich bin Setall, dein KI-Teammitglied. In Microsoft Teams kann ich:\n1. Dokumente zusammenfassen und Antworten entwerfen.\n2. Aus einer Diskussion eine Aufgabenliste machen.\n3. Erinnerungen und Berichte nach Zeitplan senden.",
    reply: "Hallo, ich bin Setall. Deine Microsoft-Organisation ist noch nicht mit Setall verbunden.",
    setup: (url: string) => `Zum Einrichten kann sich ein Microsoft-Teams-Admin oder globaler Admin hier registrieren oder anmelden: ${url}\n\nDu bist kein Admin? Leite diesen Link weiter.`,
  },
};
const UNLINKED_REPLIES_PER_HOUR = { room: 30, tenant: 200 };

// Every install and every message to Waka is answered once. The hourly limits keep a tenant nobody has linked from
// driving unbounded messages, directory reads or rows. Only hashes are stored.
async function claimUnlinkedReply(tenant: string, room: string, activityId: string) {
  const cache = tables.chatStateCache;
  const keyPrefix = "openwaka:teams-unlinked";
  const hash = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  const tenantKey = hash(tenant);
  const roomKey = hash(tenant, room) + ":";
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${keyPrefix} AND expires_at <= now()`);
  return transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${keyPrefix + tenantKey}, 0))`);
    const recent = await tx.select({ key: cache.cacheKey }).from(cache)
      .where(and(eq(cache.keyPrefix, keyPrefix), eq(cache.value, tenantKey), gt(cache.expiresAt, sql`now()`)));
    if (recent.length >= UNLINKED_REPLIES_PER_HOUR.tenant ||
        recent.filter(({ key }) => key.startsWith(roomKey)).length >= UNLINKED_REPLIES_PER_HOUR.room) return false;
    const [claimed] = await tx.insert(cache).values({
      keyPrefix, cacheKey: roomKey + hash(activityId), value: tenantKey, expiresAt: sql`now() + interval '1 hour'`,
    }).onConflictDoNothing().returning({ key: cache.cacheKey });
    return !!claimed;
  });
}

type UnlinkedActivity = SenderActivity & { id?: string; raw: TeamsMessageActivity["raw"] };

// No Waka team has linked this tenant. Point an internal employee who installed or addressed Waka to setup.
async function replyUnlinked(activity: UnlinkedActivity, target: TeamsHandle, tenant: string, notice: "welcome" | "reply") {
  const settings = readTeamsSettings();
  const from = inboundAccount.safeParse(activity.raw.from ?? activity.from).data;
  if (!settings || (settings.allowedTenants && !settings.allowedTenants.includes(tenant.toLowerCase())) || !await teamsOpenToNewTeams() ||
      teamsSharedChannel(activity.raw) || !from || (from.tenantId !== undefined && from.tenantId !== tenant) || outsideRole(from)) return;
  const room = activity.conversation.id.split(";messageid=")[0]!;
  // Claim first: directory reads are limited too.
  if (!await claimUnlinkedReply(tenant, room, activity.id || String(activity.raw.timestamp)) || !await senderProfile(target, room, tenant, activity.from)) return;
  if (activity.scope !== "personal") {
    const roster = activity.scope === "channel"
      ? await channelConnectorRoster(target, room, teamsVerificationDeadline()) : await readMembers(target, room, "members");
    const people = z.array(participant).safeParse(Array.isArray(roster) ? roster.filter(person => person?.id !== activity.recipient.id) : null);
    if (!people.success || !people.data.every(person => kind(person, tenant) === "internal")) return;
  }
  const locale = acceptLanguageLocale(typeof activity.raw.locale === "string" ? activity.raw.locale : null) ?? "en";
  const copy = unlinked[locale];
  const text = [copy[notice], copy.setup(settings.appOrigin + "/setup?app=teams"), ...(notice === "welcome" ? [teamsAiNotice[locale]] : [])];
  await target.sendActivity({ textFormat: "plain", text: text.join("\n\n") });
}

/** Greets an organization that installed Waka before any Waka team linked it. True when no team has. */
export async function welcomeUnlinked(activity: UnlinkedActivity, target: TeamsHandle, tenant: string) {
  if (await installedRoom(tenant, activity.conversation.id)) return false;
  await replyUnlinked(activity, target, tenant, "welcome").catch(() => console.warn("Could not welcome an unlinked Teams organization"));
  return true;
}

const followCopy = {
  en: { on: "Follow-ups without a mention are on in this channel.", off: "Follow-ups without a mention are off in this channel.", forbidden: "Only Setall team admins can change follow-ups." },
  zh: { on: "此频道已开启免提及追问。", off: "此频道已关闭免提及追问。", forbidden: "只有 Setall 团队管理员可以更改追问设置。" },
  de: { on: "Nachfragen ohne Erwähnung sind in diesem Kanal aktiviert.", off: "Nachfragen ohne Erwähnung sind in diesem Kanal deaktiviert.", forbidden: "Nur Setall-Teamadmins können diese Einstellung ändern." },
  "pt-BR": { on: "As respostas sem menção estão ativadas neste canal.", off: "As respostas sem menção estão desativadas neste canal.", forbidden: "Somente administradores da equipe Setall podem alterar esta opção." },
};

// Caching background text needs an internal sender, not a decision to act. Reuse that check briefly so a busy
// room does not read its roster for every message. A room that became external never supplies its text to a turn.
const AMBIENT_MS = 5 * 60_000;
const ambientSenders = new Map<string, number>();

/** Called only after the Teams adapter has verified the webhook and the service URL. */
export async function admitTeamsMessage(activity: TeamsMessageActivity, target: TeamsHandle, respond: (text: string) => Promise<unknown>,
  stopping = false, source?: "edited_mention" | "reaction") {
  if (!activity.tenantId) return null;
  const link = await db.query.teamsConnection.findFirst({ where: { teamsTenantId: activity.tenantId } });
  const follow = !stopping && activity.scope !== "personal" && !activity.isBotMentioned;
  if (!link) {
    if (!stopping && !follow) await replyUnlinked(activity, target, activity.tenantId, activity.text.trim().toLowerCase() === "help" ? "welcome" : "reply")
      .catch(() => console.warn("Could not answer an unlinked Teams organization"));
    return null;
  }
  if (!await teamsEnabled(link.organizationId) || (link.botId && link.botId !== activity.recipient.id)) return null;
  const room = { orgId: link.organizationId, connectionId: link.id, room: activity.conversation.id.split(";messageid=")[0]! };
  if (teamsSharedChannel(activity.raw)) {
    await markTeamsShared(room);
    if (activity.scope !== "channel") return null;
  }
  const timestamp = typeof activity.raw.timestamp === "string" ? Date.parse(activity.raw.timestamp) : Date.now();
  // A delayed delivery from an earlier installation cannot provide context or start a follow-up.
  if (follow && (!Number.isFinite(timestamp) || timestamp < link.createdAt.getTime())) return null;
  const root = activity.scope === "channel" ? target.replyToActivityId : "";
  if (follow && root == null) return null;
  const topLevel = activity.scope === "channel" && root === activity.id && !activity.replyToId;
  const stream = { ...room, ...(activity.scope === "channel" && !topLevel && root && { thread: root }) };
  const entry = { id: activity.id, text: activity.text, author: activity.from.name };
  if (source === "edited_mention") {
    await reviseTeamsMessage(stream, activity.id, entry).catch(() => console.warn("Could not revise Teams context"));
    if (follow) return null;
  }
  const remember = () => rememberTeamsMessage(stream, { ...entry, timestamp })
    .catch(() => console.warn("Could not cache Teams context"));
  // Top-level posts and messages outside an active thread supply background only. They never write a membership.
  const ambient = follow && (topLevel || !await followsTeamsThread(room, root!) ||
    (activity.scope === "channel" && !await teamsFollowEnabled(room)));
  const ambientKey = JSON.stringify([link.id, room.room, activity.from.id, activity.from.aadObjectId]);
  /** A person wrote in a channel or group chat with only colleagues. Routines look only at teams where that happened. */
  const active = async () => {
    const team = activity.scope === "channel" && z.object({ channelData: z.object({ team: z.object({ id: z.string().min(1) }) }) }).safeParse(activity.raw).data?.channelData.team.id;
    await Promise.all([team && noteTeamsActivity(room, team), ambient && recordHumanActivity(link.organizationId)])
      .catch(() => console.warn("Could not record team activity"));
  };
  if (ambient && (ambientSenders.get(ambientKey) ?? 0) > Date.now()) {
    await Promise.all([remember(), active()]);
    return null;
  }
  const command = activity.scope === "channel" && activity.isBotMentioned &&
    activity.attachments.every(file => file.contentType === "text/html" && !file.name && !file.contentUrl)
    ? /^follow-ups (on|off)$/i.exec(activity.text.trim())?.[1]?.toLowerCase() : undefined;
  const verified = await verifySender(activity, target, link.teamsTenantId, room).catch(() => null);
  const fingerprint = verified?.fingerprint;
  const person = verified?.person;
  // An external room takes written questions only.
  const unsupported = !!fingerprint && (!!command || stopping || follow || !activity.text.trim() || activity.text.trim().toLowerCase() === "help" ||
    activity.attachments.some(file => file.contentType !== "text/html" || file.name || file.contentUrl));
  if (unsupported && !activity.isBotMentioned) return null;
  if (follow && person) await remember();
  if (person && !fingerprint && !stopping) await active();
  if (ambient) {
    if (person) {
      if (ambientSenders.size >= 5000) ambientSenders.clear();
      ambientSenders.set(ambientKey, Date.now() + AMBIENT_MS);
    }
    return null;
  }
  const access = person && await personAccess(link.id, person);
  const denied = access === "blocked" || access === "not_listed";
  const open = !fingerprint || await teamsExternalEnabled(link.organizationId);
  const member = person && !denied && open && !unsupported &&
    await resolveMember(link, person, activity.recipient.id, activity.serviceUrl, !command && !stopping && !follow && !fingerprint, access === "listed");
  if (!member || member === "joinable") {
    // Limit public notices per person, even if each mention starts a fresh thread, so the next colleague also gets an
    // answer. Guests and people Teams did not confirm share one limit per room.
    if ((unsupported || !stopping) && !follow &&
        await claimRefusal(link.id, room.room, activity.scope === "personal" ? activity.id : person?.id ?? null)) {
      const team = await db.query.organization.findFirst({ where: { id: link.organizationId }, columns: { replyLanguage: true } });
      const locale = isLocale(team?.replyLanguage) ? team.replyLanguage : "en";
      if (denied) captureProductEvent("waka_channel_access_refused", { orgId: link.organizationId, source: "agent" },
        { channel: "teams", reason: access, audience_class: activity.scope === "personal" ? "direct" : "room" });
      const { ask, admin, or, settings } = restricted[locale];
      const origin = readTeamsSettings()?.appOrigin;
      if (!team) return null;
      if (denied && !fingerprint) {
        await respond(ask((await teamAdminNames(link.organizationId)).join(or) || admin) + (origin ? ` [${settings}](${new URL(withOrg("/channels/teams", link.organizationId), origin)})` : ""));
      } else if (person && fingerprint && !denied && (unsupported || !open)) {
        await respond(withPrivateChatLink(external[locale][open ? "textOnly" : "closed"], locale).text);
      } else {
        await respond(refusal[locale]);
      }
    }
    return null;
  }
  const roomMention = activity.isBotMentioned && !fingerprint && !stopping && source !== "reaction" && activity.scope !== "personal" &&
    activity.attachments.every(file => file.contentType === "text/html");
  let references: TeamsMessageActivity["attachments"] = [];
  if (roomMention) {
    const message = { room: room.room, id: activity.id, author: person.aadObjectId };
    if (activity.scope === "groupChat") {
      references = await teamsMessageReferences(link.teamsTenantId, { ...message, scope: "groupChat" });
    } else if (verified?.host && root) {
      references = await teamsMessageReferences(link.teamsTenantId, { ...message, scope: "channel", team: verified.host, root });
    }
  }
  if (!references.length && (command === "off" || command === "on")) {
    if (typeof activity.raw.timestamp !== "string") return null;
    const result = await setTeamsFollow(room, member.userId, command === "on", new Date(timestamp));
    if (result) {
      const team = await db.query.organization.findFirst({ where: { id: room.orgId }, columns: { replyLanguage: true } });
      await respond(followCopy[isLocale(team?.replyLanguage) ? team.replyLanguage : "en"][result === "forbidden" ? result : command]);
    }
    return null;
  }
  let context: { at: number; read: (after?: number) => Promise<string | undefined> } | undefined;
  if (!stopping && !fingerprint && activity.scope !== "personal" && timestamp >= link.createdAt.getTime()) {
    context = { at: timestamp, read: after => teamsChannelContext(stream, timestamp, activity.id, after).catch(() => undefined) };
    if (!follow && source !== "reaction" && !references.length) await remember();
  }
  return {
    references, context, memberId: member.id, connectionId: link.id,
    auth: {
      authenticator: "waka-teams", principalType: "user" as const, principalId: member.userId,
      attributes: {
        orgId: link.organizationId, userId: member.userId, memberId: member.id,
        teamsTenantId: link.teamsTenantId, teamsAadObjectId: person.aadObjectId,
        teamsConversationId: activity.conversation.id, teamsConversationType: activity.scope,
        ...(fingerprint && { teamsExternalFingerprint: fingerprint }),
        teamsReplyToId: target.replyToActivityId ?? "",
      },
    },
  };
}
