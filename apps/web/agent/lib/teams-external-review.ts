import { randomUUID } from "node:crypto";
import { db, tables, updateDoc, type TeamsThread } from "@waka/db";
import { sql } from "drizzle-orm";
import type { TeamsAttachment, TeamsMessageBody } from "eve/channels/teams";

import { shareChatFile } from "../../lib/api/chat-file";
import { docsPublicOrigin } from "../../lib/docs-origin";
import { docReaderPath } from "../../lib/doc-path";
import type { TeamsConnection } from "../../lib/teams-connection";
import { chatAudience, requireScheduledTeamsAudience, teamsNeedsReview } from "./chat-audience";
import { deliverFinalReply } from "./final-reply";
import { verifyTeamsActor } from "./teams-auth";
import { openTeamsDm, postTeams } from "./teams-connector";
import { resolveTeamsMember } from "./teams-member";
import { recordTeamsPost } from "./teams-thread-cache";
import type { MemberAuth } from "./tool-support";
import { SCRATCH_WORKSPACE } from "./workspace";

type Link = { filename: string; url: string } | { id: string; title: string; url: string };
type Review = { ref: TeamsThread; dm: string; memberId: string; userId: string; text: string; links: Link[] };
type Session = { id: string; auth: MemberAuth };
const stagePrefix = "openwaka:teams-stage";
const reviewPrefix = "openwaka:teams-review";

function stageKey(session: Session, turnId: string) {
  const attrs = session.auth.current?.attributes;
  const memberId = attrs?.memberId ?? attrs?.scheduledRecipientMemberId;
  if (!attrs?.orgId || !memberId || !session.id || !turnId) throw new Error("teams_turn_unavailable");
  return `${attrs.orgId}:${memberId}:${JSON.stringify([session.id, turnId])}`;
}

export async function stageTeamsLink(session: Session, turnId: string, link?: Link) {
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${stagePrefix}, ${stageKey(session, turnId)}, ${JSON.stringify(link ? [link] : [])}, now() + interval '24 hours')
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET
      value = (chat_state_cache.value::jsonb || excluded.value::jsonb)::text, expires_at = excluded.expires_at
  `);
}

export async function hasTeamsReview(session: Session, turnId?: string) {
  if (session.auth.current?.authenticator !== "waka-teams" || !turnId) return false;
  if (session.auth.current.attributes.teamsReview === "true") return true;
  return !!await db.query.chatStateCache.findFirst({
    where: { keyPrefix: stagePrefix, cacheKey: stageKey(session, turnId), expiresAt: { gt: new Date() } }, columns: { cacheKey: true },
  });
}

async function takeLinks(session: Session, turnId: string): Promise<Link[]> {
  const [row] = await db.execute<{ value: string }>(sql`
    DELETE FROM chat_state_cache WHERE key_prefix = ${stagePrefix} AND cache_key = ${stageKey(session, turnId)}
      AND expires_at > now() RETURNING value
  `, "objects");
  return row ? JSON.parse(row.value) : [];
}

export function teamsCard(body: NonNullable<TeamsAttachment["content"]>[], actions: NonNullable<TeamsAttachment["content"]>[]): TeamsMessageBody {
  return { attachments: [{ contentType: "application/vnd.microsoft.card.adaptive",
    content: { type: "AdaptiveCard", version: "1.5", body, actions } }] };
}

const openLink = (link: Link) => ({
  type: "Action.OpenUrl", url: link.url, title: "filename" in link ? link.filename : link.title,
});
const block = (text: string) => ({ type: "TextBlock", text, wrap: true });

export async function teamsPrivateConversation(connection: TeamsConnection, ref: TeamsThread) {
  if (ref.conversationType === "personal") return ref.conversationId;
  if (!connection.botId) throw new Error("teams_dm_unavailable");
  const dm = await openTeamsDm(connection.serviceUrl, ref.tenantId, connection.botId, ref.userId);
  if (dm === ref.conversationId) throw new Error("teams_dm_unavailable");
  return dm;
}

async function postFile(connection: TeamsConnection, ref: TeamsThread, file: Link) {
  const card = teamsCard([block("Sign in to OpenWaka to download this file.")], [openLink(file)]);
  const sent = await postTeams(connection.serviceUrl, ref.conversationId, card, ref.replyToActivityId);
  await recordTeamsPost(connection, ref, sent.id, openLink(file).title);
}

export async function sendTeamsFile(session: Session, turnId: string, upload: { filename: string; data: Buffer }, directory?: string) {
  const { member, ref, connection } = await verifyTeamsActor(session.auth, false);
  const scheduled = !!session.auth.current?.attributes.scheduledOccurrenceId;
  async function checkDestination() {
    const room = await chatAudience(session.auth);
    if (!room.teamsRecipient || room.teamsRecipient.memberId !== member.memberId) throw new Error("teams_member_unavailable");
    if (scheduled) await requireScheduledTeamsAudience(session.auth, room);
    if (directory && !(room.audience === "direct" ? ["/member/workspace", "/workspace"].includes(directory)
      : room.teamAllowed ? directory === "/team/workspace" : directory === SCRATCH_WORKSPACE)) throw new Error("teams_audience_changed");
    return teamsNeedsReview(room, scheduled);
  }
  const review = await checkDestination();
  const link = await shareChatFile(member.orgId, member.userId, upload);
  // Uploading can take time. Recheck the original recipient and roster before exposing even a filename.
  if (await checkDestination() || review || await hasTeamsReview(session, turnId)) {
    await stageTeamsLink(session, turnId, link);
  } else {
    await postFile(connection, ref, link);
  }
  return link;
}

export async function reviewTeamsReply(session: Session, turnId: string, text = "") {
  const links = await takeLinks(session, turnId);
  if (!text && !links.length) return;
  const { connection, ref, member } = await verifyTeamsActor(session.auth);
  const dm = await teamsPrivateConversation(connection, ref);
  const id = randomUUID();
  const review: Review = { ref, dm, userId: member.userId, memberId: member.memberId, text, links };
  const cacheKey = `${member.orgId}:${member.memberId}:${id}`;
  await db.insert(tables.chatStateCache).values({
    keyPrefix: reviewPrefix, cacheKey, value: JSON.stringify(review), expiresAt: new Date(Date.now() + 86_400_000),
  });
  const title = "Review the reply before posting to " + ref.conversationId;
  const warning = "Approval makes the new Docs public. Anyone with a link can read them.";
  // Split long replies across cards. Offer actions only after the entire draft has reached the DM.
  const chunks = text.match(/[\s\S]{1,5000}/gu) ?? [""];
  for (const part of chunks.slice(0, -1)) await postTeams(connection.serviceUrl, dm, teamsCard([block(title), block(part)], []));
  const actions = ["Post to channel", "Reject"].map((title, i) => ({
    type: "Action.Submit", title, data: { wakaReview: id, decision: i ? "reject" : "post" },
  }));
  await postTeams(connection.serviceUrl, dm, teamsCard([
    block(title), block(chunks.at(-1)!), ...(links.some(item => "id" in item) ? [block(warning)] : []),
    ...links.map(link => ({ type: "ActionSet", actions: [openLink(link)] })),
  ], actions));
}

export async function handleTeamsReviewAction(connection: TeamsConnection, dm: string, sender: string, id: string, decision: unknown) {
  if (decision !== "post" && decision !== "reject") return;
  const orgId = connection.organizationId;
  const [pending] = await db.execute<{ value: string; cache_key: string }>(sql`
    SELECT value, cache_key FROM chat_state_cache WHERE key_prefix = ${reviewPrefix}
      AND starts_with(cache_key, ${orgId + ":"}) AND right(cache_key, ${id.length + 1}) = ${":" + id} AND expires_at > now()
  `, "objects");
  if (!pending) return;
  const review: Review = JSON.parse(pending.value);
  const { ref, userId, memberId, links } = review;
  if (review.dm !== dm || ref.userId !== sender || ref.connectionId !== connection.id || ref.tenantId !== connection.teamsTenantId) return;
  const member = await resolveTeamsMember(connection, ref, false, true);
  if (!member || member.userId !== userId || member.memberId !== memberId || member.orgId !== orgId) return;
  if (decision === "post" && !connection.allowExternalChannels) return;
  const [claimed] = await db.execute(sql`
    DELETE FROM chat_state_cache WHERE key_prefix = ${reviewPrefix} AND cache_key = ${pending.cache_key}
      AND value = ${pending.value} AND expires_at > now() RETURNING cache_key
  `, "objects");
  if (!claimed || decision === "reject") return;
  const actor = { organizationId: orgId, userId };
  const published: string[] = [];
  let text = review.text;
  let delivered = false;
  try {
    for (const doc of links) {
      if (!("id" in doc)) continue;
      const current = await db.query.doc.findFirst({ where: { id: doc.id, organizationId: orgId, createdByUserId: userId, visibility: "team" } });
      if (!current) throw new Error("teams_doc_unavailable");
      await updateDoc(actor, doc.id, { visibility: "public" });
      published.push(doc.id);
      const origin = docsPublicOrigin();
      const url = origin ? origin + docReaderPath(doc.id) : doc.url;
      text = text.includes(doc.url) ? text.replaceAll(doc.url, () => url) : text + "\n" + url;
    }
    if (text) {
      const posted = await deliverFinalReply("teams", () => postTeams(connection.serviceUrl, ref.conversationId, text, ref.replyToActivityId));
      delivered = true;
      await recordTeamsPost(connection, ref, posted.id, text);
    }
    for (const file of links) if ("filename" in file) await postFile(connection, ref, file);
  } catch {
    if (!delivered) for (const docId of published) await updateDoc(actor, docId, { visibility: "team" });
    await postTeams(connection.serviceUrl, dm, "Delivery failed. Check the conversation before trying again.");
  }
}
