import { z } from "zod";

import { claimTeamsQuestion, recordTeamsQuestion, reviseTeamsMessage, type TeamsStream } from "./teams-history";
import { installedRoom } from "./teams-member";

/** Why a message reached the adapter when it was not a new message. */
export type TeamsSource = { kind: "edited_mention" } | { kind: "reaction"; askedAt: number };

const DAY = 86_400_000;
const text = z.string().min(1);
const envelope = z.looseObject({
  type: z.enum(["messageUpdate", "messageDelete", "messageReaction"]), channelId: z.literal("msteams"), id: text.optional(), replyToId: text.optional(),
  from: z.looseObject({ id: text }), recipient: z.looseObject({ id: text }),
  conversation: z.looseObject({ id: text, tenantId: text.optional() }),
  channelData: z.looseObject({ eventType: z.string().optional(), tenant: z.object({ id: text }) }),
  reactionsAdded: z.array(z.object({ type: z.string() })).optional(),
});

// Thumbs up (including skin tones) and check marks. Microsoft lists the names in its Teams reactions reference.
const yes = /^(?:like|yes(?:-tone[1-5])?|2705_whiteheavycheckmark|2714_heavycheckmark)$/;

const question = z.object({
  conversationId: text, conversationType: text, replyToId: z.string(), aadObjectId: text, askedAt: z.number(),
});

const asker = z.object({
  orgId: text, teamsConnectionId: text, teamsConversationId: text, teamsConversationType: text,
  teamsReplyToId: z.string(), teamsUserId: text, teamsAadObjectId: text,
});

/** Remember a reply that ends by asking the requester something, so their reaction to it can answer. */
export async function noteTeamsQuestion(attrs: Record<string, unknown>, messageId: string | undefined, reply: string) {
  const id = asker.safeParse(attrs).data;
  if (!id || !messageId || !/[?？][\s*_~"'”’»)）\]】]*$/.test(reply)) return;
  await recordTeamsQuestion({ orgId: id.orgId, connectionId: id.teamsConnectionId, room: id.teamsConversationId.split(";messageid=")[0]! },
    id.teamsUserId, messageId, JSON.stringify({
      conversationId: id.teamsConversationId, conversationType: id.teamsConversationType, replyToId: id.teamsReplyToId,
      aadObjectId: id.teamsAadObjectId, askedAt: Date.now(),
    } satisfies z.infer<typeof question>)).catch(() => console.warn("Could not record a Teams question"));
}

/**
 * Eve dispatches only new messages. Turn a verified edit or reaction into the message it stands for,
 * so it passes the same signature, sender, room and session checks. Deletions only drop the stored excerpt.
 */
export async function teamsMessageFor(raw: unknown): Promise<{ activity: object; source: TeamsSource } | undefined> {
  const event = envelope.safeParse(raw).data;
  if (!event) return;
  const { id, conversation, channelData } = event;
  const tenant = channelData.tenant.id;
  if (conversation.tenantId && conversation.tenantId !== tenant) return;
  const [base, anchor] = conversation.id.split(";messageid=");
  if (event.type === "messageUpdate") {
    // Teams message IDs are the time the message was sent, in milliseconds.
    const sent = /^\d{13}$/.test(id ?? "") ? Number(id) : NaN;
    if (channelData.eventType !== "editMessage" || conversation.conversationType === "personal" || !(Date.now() - sent < DAY)) return;
    return { activity: { ...event, type: "message", timestamp: new Date(sent).toISOString() }, source: { kind: "edited_mention" } };
  }
  const room = await installedRoom(tenant, base!);
  if (!room) return;
  if (event.type === "messageDelete") {
    const thread = conversation.conversationType === "channel" ? anchor ?? event.replyToId : undefined;
    const stream: TeamsStream = { ...room, ...(thread !== id && { thread }) };
    if (id && channelData.eventType === "softDeleteMessage") await reviseTeamsMessage(stream, id);
    return;
  }
  if (!event.replyToId || !event.reactionsAdded?.some(reaction => yes.test(reaction.type))) return;
  const saved = await claimTeamsQuestion(room, event.from.id, event.replyToId);
  if (!saved) return;
  const asked = question.parse(JSON.parse(saved));
  return {
    source: { kind: "reaction", askedAt: asked.askedAt },
    activity: {
      ...event, type: "message", id: "reaction:" + event.replyToId, text: "<at>Setall</at> 👍",
      from: { aadObjectId: asked.aadObjectId, ...event.from },
      conversation: { ...conversation, id: asked.conversationId, conversationType: asked.conversationType },
      replyToId: asked.replyToId || undefined, attachments: [],
      entities: [{ type: "mention", mentioned: { id: event.recipient.id }, text: "<at>Setall</at>" }],
    },
  };
}
