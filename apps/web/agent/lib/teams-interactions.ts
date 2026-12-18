import { db, teamsThreadTarget } from "@waka/db";
import type { TeamsChannel, TeamsChannelState, TeamsMessageBody, TeamsThread } from "eve/channels/teams";

import { offeredBudget } from "../../lib/aisa-choices";
import { batchRows, selectedIndices } from "../../lib/batch-selection";
import type { TeamsConnection } from "../../lib/teams-connection";
import { teamsAuth, verifyTeamsActor } from "./teams-auth";
import { callTeamsConnectorApi, postTeams } from "./teams-connector";
import { teamsPrivateConversation } from "./teams-external-review";
import { resolveTeamsMember } from "./teams-member";
import { record, type MemberAuth } from "./tool-support";

// Keep Eve's native eve_input payloads, question choices, approval IDs and sign-in actions intact.
// Only Waka's optional budget and item selection controls need additional form data.
export function teamsControls(message: TeamsMessageBody, chatId: string) {
  const copy = structuredClone(message);
  for (const attachment of copy.attachments ?? []) {
    const card = record(attachment.content);
    if (!card || !Array.isArray(card.actions)) continue;
    for (const button of [...card.actions]) {
      const data = record(button.data);
      if (!data) continue;
      data.wakaChat = chatId;
      const input = record(data.eve_input);
      if (input?.optionId !== "approve" || typeof input.prompt !== "string") continue;
      const offer = offeredBudget(input.prompt);
      if (offer) card.actions.push({ ...button, title: offer.label, data: { ...data, wakaBudget: String(offer.micros) } });
      const batch = batchRows(input.prompt);
      if (batch && Array.isArray(card.body)) {
        const choices = batch.rows.map((title, i) => ({ title: title.slice(0, 100), value: String(i + 1) }));
        card.body.push({ type: "Input.ChoiceSet", id: "wakaSelection", isMultiSelect: true, style: "expanded",
          choices, value: choices.map(choice => choice.value).join(",") });
      }
    }
  }
  return copy;
}

export function submittedTeamsData(value: unknown) {
  return record(record(record(value)?.action)?.data) ?? record(value);
}

export async function teamsAnswer(connection: TeamsConnection, sender: string, data: Record<string, unknown>) {
  if (typeof data.wakaChat !== "string") return null;
  const chat = await db.query.chat.findFirst({
    where: { id: data.wakaChat, organizationId: connection.organizationId, platform: "teams" },
  });
  if (!chat) return null;
  const ref = teamsThreadTarget(chat.channelId);
  if (ref.userId !== sender || ref.connectionId !== connection.id) return null;
  const member = await resolveTeamsMember(connection, ref, false, true);
  if (!member || chat.threadRootId !== member.memberId) return null;
  const input = record(data.eve_input);
  const extra: Record<string, string> = {};
  if (typeof input?.requestId === "string" && input.optionId === "approve" && typeof input.prompt === "string") {
    const batch = batchRows(input.prompt);
    if (batch) {
      const selection = selectedIndices(data.wakaSelection, batch.rows.length);
      if (!selection?.length) return null;
      extra.batchSelection = selection.join(",");
      extra.batchInteraction = input.requestId;
    }
    if (data.wakaBudget !== undefined) {
      const offer = offeredBudget(input.prompt);
      if (!offer || data.wakaBudget !== String(offer.micros)) return null;
      extra.budgetInteraction = input.requestId;
      extra.budgetMicros = data.wakaBudget;
    }
  }
  return { ref, member, auth: teamsAuth(connection, ref, member, extra) };
}

type Context = { session: { auth: MemberAuth }; thread: TeamsThread; state: TeamsChannelState & { wakaPromptDm?: string } };
type Handler = (event: unknown, ctx: Context) => Promise<void>;

// Keep the native HITL renderer and its settlement edits, routing the cards privately to the requester.
export function privateTeamsInteractions(channel: TeamsChannel) {
  const adapter = Reflect.get(channel, "adapter") as Record<"interaction.opened" | "interaction.settled", Handler>;
  for (const key of ["interaction.opened", "interaction.settled"] as const) {
    const native = adapter[key];
    adapter[key] = async (event, ctx) => {
      if (ctx.session.auth.current?.attributes.scheduledOccurrenceId) return;
      const { connection, ref, member } = await verifyTeamsActor(ctx.session.auth);
      const chat = await db.query.chat.findFirst({
        where: { organizationId: member.orgId, platform: "teams", threadRootId: member.memberId, channelId: JSON.stringify(ref) },
        columns: { id: true },
      });
      if (!chat) return;
      const dm = ctx.state.wakaPromptDm ??= await teamsPrivateConversation(connection, ref);
      return native(event, { ...ctx, thread: {
        ...ctx.thread,
        post: message => postTeams(connection.serviceUrl, dm, typeof message === "string" ? message : teamsControls(message, chat.id)),
        async update(id, message) {
          const path = `/v3/conversations/${encodeURIComponent(dm)}/activities/${encodeURIComponent(id)}`;
          const raw = await callTeamsConnectorApi(connection.serviceUrl, dm, path,
            { type: "message", ...(typeof message === "string" ? { text: message } : message) }, "PUT");
          return { id, raw };
        },
      } });
    };
  }
}
