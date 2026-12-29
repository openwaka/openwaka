import { db } from "@waka/db";
import type { TeamsHandle } from "eve/channels/teams";
import { z } from "zod";

import { captureProductEvent } from "../../lib/analytics/product-server";
import {
  canOpenDoc, canShareDoc, claimDocRequest, decideDocRequest, docRequestNames, dropDocRequest,
} from "../../lib/api/doc-access-requests";
import { authBaseURL } from "../../lib/auth/origin";
import { isSlackPlaceholderEmail } from "../../lib/auth/placeholder-email";
import { DOC_ACCESS_COPY, docAccessText, settlesDocRequest, type DocRequestNames } from "@waka/protocol/doc-access-copy";
import { docReaderPath } from "../../lib/doc-path";
import { docUrl } from "../../lib/docs-origin";
import { emailLocale, type Locale } from "../../lib/locale";
import { bestEffortNotice, MAX_ADMIN_RECIPIENTS, sendNotice, type Notice } from "../../lib/notification-emails";
import { withOrg } from "../../lib/org-link";
import type { DocAccessRequest } from "@waka/protocol/web-chat";
import { escapeSlackTextChunk } from "./approval-ux";
import { cardText } from "./connector-approval-copy";
import { memberLocale } from "./connector-sign-in";
import { deliverPrivately, postTeamsPrivately } from "./skill-review";
import { plain, run, section, slackMessage, teamsMessage } from "./skill-review-cards";
import { postMemberDm } from "./slack-dm";
import { slackTeamLocale } from "./slack-follow";
import { resolveSlackMember } from "./slack-member";
import { deliverSlackSignInResponseUrl, postSlackResponseNotice } from "./slack-sign-in";
import { fetchSlack, type slackWebhookPayload, type SlackWebhookConnection } from "./slack-webhook";
import { pressedData, pressLocale, privatePress, type TeamsPress } from "./teams-card-press";
import { currentTeamsSender, teamsSender } from "./teams-member";

/**
 * Asks whoever may share a Doc whether a teammate can see it, and tells the teammate once they can. The person who asked never
 * learns from Waka that a Doc exists before they can open it: see the routes in agent/channels/doc-access.ts.
 */

export const DOC_ACCESS_ACTIONS = "waka_doc_access_";
const ALLOW = DOC_ACCESS_ACTIONS + "allow";
const DECLINE = DOC_ACCESS_ACTIONS + "decline";

export const docRequestSchema = z.object({ docId: z.string().regex(/^[\w-]{1,64}$/), memberId: z.string().regex(/^[\w-]{1,128}$/) });
type Later = (task: Promise<unknown>) => void;

const recipientColumns = {
  columns: { id: true, organizationId: true, userId: true }, with: { user: { columns: { email: true, emailVerified: true, locale: true } } },
} as const;
type Recipient = { id: string; organizationId: string; userId: string; user: { email: string; emailVerified: boolean; locale: string | null } };

const pageUrl = (docId: string) => docUrl(docId, { visibility: "specific", primaryOrigin: authBaseURL() });
/** A name or title in a message that a chat app or the page renders as Markdown. */
const literal = (text: string) => cardText(text, "waka-web");

/** The person does not use Waka there, so the next place is tried and there is nothing to report. */
const ELSEWHERE = /_(?:not_linked|not_configured|member_unavailable|recipient_unavailable)$/;

/**
 * Web chat always, then the first app that takes the message. Without one, WhatsApp, where Meta can still refuse it later, and
 * so an email as well. True when web chat or an app took it: neither WhatsApp nor an email says whether it arrived.
 */
async function deliver(to: Recipient, message: {
  web: () => Promise<void>; slack: Parameters<typeof postMemberDm>[1]; teams: object;
  /** For the phone apps. It has the whole address, because iMessage can lose the one behind a label. */
  text: string; notice: (locale: Locale) => Notice;
}): Promise<boolean> {
  const member = { organizationId: to.organizationId, memberId: to.id, userId: to.userId };
  const accepted = (place: string, send: () => Promise<unknown>) => send().then(() => true, (error: unknown) => {
    if (!(error instanceof Error && ELSEWHERE.test(error.message))) console.warn("[docs] Could not send a message about access to a document", place);
    return false;
  });
  const web = await accepted("web", message.web);
  if (await accepted("slack", () => postMemberDm(member, message.slack)) || await accepted("teams", () => postTeamsPrivately(member, message.teams)) ||
      await accepted("telegram", () => deliverPrivately("telegram", member, message.text)) ||
      await accepted("imessage", () => deliverPrivately("imessage", member, message.text))) return true;
  await accepted("whatsapp", () => deliverPrivately("whatsapp", member, message.text));
  if (to.user.emailVerified) await bestEffortNotice(() => sendNotice(to.user, message.notice));
  return web;
}

type Card = { request: DocAccessRequest; names: DocRequestNames; /** The reader created the Doc. */ created: boolean; locale: Locale };

const question = ({ names: { title, name }, created, locale }: Card, shown = (text: string) => text) => {
  const copy = DOC_ACCESS_COPY[locale];
  return copy[created ? "toCreator" : "toAdmin"](shown(name ?? copy.someone), shown(title));
};
/** The address tells two people with the same name apart. */
const address = ({ names: { name, email } }: Card) => email !== name && email ? [email] : [];

function slackCard(card: Card, readerEmail: string, notice?: string) {
  const { request, locale } = card;
  const copy = DOC_ACCESS_COPY[locale];
  const value = JSON.stringify(request);
  return slackMessage(escapeSlackTextChunk(question(card)), [
    section(question(card)),
    ...address(card).map(email => ({ type: "context", elements: [plain(email)] })),
    ...(notice ? [section(notice)] : []),
    { type: "actions", elements: [
      { type: "button", action_id: ALLOW, style: "primary", text: plain(copy.allow, 75), value },
      { type: "button", action_id: DECLINE, text: plain(copy.decline, 75), value },
      // Someone who only uses Waka in Slack cannot sign in to the page.
      ...(isSlackPlaceholderEmail(readerEmail) ? [] : [{ type: "button", action_id: DOC_ACCESS_ACTIONS + "open", text: plain(copy.open, 75), url: pageUrl(request.docId) }]),
    ] },
  ]);
}

function teamsCard(card: Card, recipientId: string, notice?: string) {
  const { request, locale } = card;
  const copy = DOC_ACCESS_COPY[locale];
  const data = { wakaDocAccess: request, recipientId };
  return teamsMessage([
    run(question(card), { weight: "Bolder", size: "Medium" }), ...address(card).map(email => run(email)), ...(notice ? [run(notice)] : []),
  ], [
    { type: "Action.Submit", title: copy.allow, style: "positive", data: { ...data, decision: "allow" } },
    { type: "Action.Submit", title: copy.decline, data: { ...data, decision: "decline" } },
    { type: "Action.OpenUrl", title: copy.open, url: pageUrl(request.docId) },
  ]);
}

/** The Doc's creator, or up to five of the earliest admins when they left or an automation made it. Only those who may share it. */
async function whoDecides(doc: { id: string; organizationId: string; createdByUserId: string | null }): Promise<{ created: boolean; people: Recipient[] }> {
  const { id, organizationId, createdByUserId } = doc;
  const creator = createdByUserId && await db.query.member.findFirst({ where: { organizationId, userId: createdByUserId }, ...recipientColumns });
  const people = creator ? [creator] : await db.query.member.findMany({
    where: { organizationId, role: "admin" }, ...recipientColumns, orderBy: { createdAt: "asc", id: "asc" }, limit: MAX_ADMIN_RECIPIENTS,
  });
  const may = await Promise.all(people.map(({ userId }) => canShareDoc(id, userId)));
  return { created: !!creator, people: people.filter((_, i) => may[i]) };
}

/** Passes a request on. It runs after the answer to the browser and never fails, so nothing about the Doc shows there. */
export async function announceDocRequest(userId: string, docId: string) {
  try {
    if (await canOpenDoc(docId, userId)) return;
    const doc = await db.query.doc.findFirst({
      where: { id: docId }, columns: { id: true, organizationId: true, createdByUserId: true, title: true }, with: { organization: { columns: { name: true } } },
    });
    if (!doc) return;
    const { organizationId } = doc;
    const requester = await db.query.member.findFirst({
      where: { organizationId, userId }, columns: { id: true }, with: { user: { columns: { name: true, email: true } } },
    });
    if (!requester) return;
    const { created, people } = await whoDecides(doc);
    const request = { docId, memberId: requester.id };
    if (!people.length || !await claimDocRequest(request)) return;
    const asked = new Date();
    const names = docRequestNames(doc.title, requester.user);
    const { deliverDocAccess } = await import("../channels/web");
    const arrived = await Promise.all(people.map(person => {
      const card = { request, names, created, locale: emailLocale(person.user.locale) };
      const text = question(card, literal);
      const chat = new URL(withOrg("/chat", organizationId), authBaseURL()).href;
      return deliver(person, {
        web: () => deliverDocAccess(person.id, { docId, asked, request, text }),
        slack: slackCard(card, person.user.email),
        teams: teamsCard(card, person.id),
        text: [text, ...address(card).map(literal), `${DOC_ACCESS_COPY[card.locale].answer}: ${chat}`].join("\n\n"),
        notice: locale => ({
          kind: "doc_requested", organizationId, team: doc.organization.name, member: names.name ?? DOC_ACCESS_COPY[locale].someone, title: names.title, created,
        }),
      });
    }));
    if (!arrived.includes(true)) return await dropDocRequest(request);
    captureProductEvent("waka_doc_access_request_changed", { userId, orgId: organizationId },
      { action: "asked", surface: "reader", recipient: created ? "creator" : "admin" });
  } catch {
    console.warn("[docs] Could not pass on a request to open a document");
  }
}

/** Tells the person who asked that they can open the Doc now. */
async function tellRequester({ docId, memberId }: DocAccessRequest, title: string) {
  const person = await db.query.member.findFirst({ where: { id: memberId }, ...recipientColumns });
  if (!person) return;
  const { shared, open } = DOC_ACCESS_COPY[emailLocale(person.user.locale)];
  const text = shared(literal(title)), page = pageUrl(docId);
  const linked = `${text}\n\n[${open}](${page})`;
  const { deliverDocAccess } = await import("../channels/web");
  await deliver(person, {
    // The page adds a card for the Doc, named after the link.
    web: () => deliverDocAccess(memberId, { docId, asked: new Date(), text: shared(`[${literal(title)}](${docReaderPath(docId)})`) }),
    slack: linked, teams: { type: "message", textFormat: "markdown", text: linked }, text: `${text}\n\n${open}: ${page}`,
    notice: () => ({ kind: "doc_shared", title, path: docReaderPath(docId) }),
  });
}

/** Answers a request for whoever pressed a button. `later` tells the person who asked, after the presser has an answer. */
export async function answerDocRequest(
  actor: { organizationId: string; userId: string }, request: DocAccessRequest, decision: "allow" | "decline", surface: "web" | "slack" | "teams", later: Later,
) {
  const { tell, ...answer } = await decideDocRequest(actor, request, decision, surface);
  if (tell && answer.names) {
    later(tellRequester(request, answer.names.title).catch(() => console.warn("[docs] Could not tell a person that a document is shared with them")));
  }
  return answer;
}

/** Allow or Don't allow in Slack. A click counts for the person who made it, not for the one the card was sent to. */
export async function handleDocAccessAction(payload: NonNullable<ReturnType<typeof slackWebhookPayload>["payload"]>, connection: SlackWebhookConnection, later: Later) {
  const { user, team, channel, response_url: responseUrl } = payload;
  const { action_id: action, value } = payload.actions?.[0] ?? {};
  if ((action !== ALLOW && action !== DECLINE) || !value || !responseUrl || !user?.id || team?.id !== connection.slackTeamId || !channel?.id?.startsWith("D")) return;
  const say = (text: string) => postSlackResponseNotice(responseUrl, escapeSlackTextChunk(text), fetchSlack);
  let locale: Locale = "en";
  try {
    const member = await resolveSlackMember(user.id, connection.slackTeamId, false, true);
    locale = member ? await memberLocale(member.userId) : await slackTeamLocale(connection.organizationId);
    if (!member) return void await say(DOC_ACCESS_COPY[locale].forbidden);
    const request = docRequestSchema.parse(JSON.parse(value));
    const { state, names, created = false } = await answerDocRequest(
      { organizationId: member.orgId, userId: member.userId }, request, action === ALLOW ? "allow" : "decline", "slack", later);
    const text = docAccessText(state, names, locale);
    const replaceCard = (card: Parameters<typeof deliverSlackSignInResponseUrl>[1]) => deliverSlackSignInResponseUrl(responseUrl, card, fetchSlack);
    if (settlesDocRequest(state)) return void await replaceCard({ text: escapeSlackTextChunk(text), blocks: [section(text)] });
    if (!names || state === "forbidden") return void await say(text);
    // A second press can have found the request taken meanwhile and removed the buttons, so they are put back.
    const reader = await db.query.user.findFirst({ where: { id: member.userId }, columns: { email: true } });
    await replaceCard(slackCard({ request, names, created, locale }, reader?.email ?? "", text));
  } catch {
    console.warn("[docs] Could not finish the answer to a Slack request card");
    await say(DOC_ACCESS_COPY[locale].failed);
  }
}

const teamsPress = z.object({ wakaDocAccess: docRequestSchema, recipientId: docRequestSchema.shape.memberId, decision: z.enum(["allow", "decline"]) });

/** Allow or Don't allow in Teams. The card names who it was sent to, and Teams must confirm that this person pressed it. */
export async function submitTeamsDocAccess(activity: TeamsPress, target: TeamsHandle, later: Later = () => undefined): Promise<boolean> {
  const data = pressedData(activity, teamsPress);
  if (!data) return false;
  const press = await privatePress(activity, target);
  if (!press) return true;
  const { link: { id: teamsConnectionId, organizationId }, tenantId: teamsTenantId, replaceCard } = press;
  const { wakaDocAccess: request, recipientId, decision } = data;
  // Read by member, because an account that later signs in with Microsoft moves to another user.
  const reader = await db.query.member.findFirst({ where: { id: recipientId, organizationId }, ...recipientColumns });
  if (!reader || !await currentTeamsSender(activity, target, { teamsTenantId, teamsConnectionId, userId: reader.userId })) {
    if (await teamsSender(activity, target, teamsTenantId)) await target.sendActivity(DOC_ACCESS_COPY[pressLocale(activity)].ended).catch(() => undefined);
    return true;
  }
  const locale = emailLocale(reader.user.locale);
  const answer = await answerDocRequest({ organizationId, userId: reader.userId }, request, decision, "teams", later).catch(() => null);
  const { state = "failed", names, created = false } = answer ?? {};
  const text = docAccessText(state, names, locale);
  if (settlesDocRequest(state)) await replaceCard(teamsMessage([run(text)]));
  else if (names) await replaceCard(teamsCard({ request, names, created, locale }, recipientId, text));
  else await target.sendActivity(text).catch(() => undefined);
  return true;
}
