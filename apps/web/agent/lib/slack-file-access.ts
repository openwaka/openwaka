import { z } from "zod";

import { automatedTurn, liveInternalSlackChat } from "./chat-audience";
import { requireScopes } from "./slack-channel-manage";
import { readSlackRoom, slackChannelHasMember, SLACK_VERIFICATION_MS } from "./slack-channel-meta";
import type { MemberAuth } from "./tool-support";

type Kind = "canvas" | "list";
export const unavailableFile = (kind: Kind) =>
  `This Slack ${kind} is unavailable here. Check the link and your permissions, share the ${kind} in this channel or ask in a DM.`;

const share = z.object({ access: z.string().optional(), team_id: z.string().optional() });
const shares = z.record(z.string(), z.array(share));
const slackFile = z.object({
  id: z.string().optional(), filetype: z.string().optional(), mimetype: z.string().optional(),
  title: z.string(), permalink: z.string().min(1), user: z.string().optional(),
  org_or_workspace_access: z.string().optional(), teams_shared_with: z.array(z.string()).optional(),
  dm_mpdm_users_with_file_access: z.array(share.extend({ user_id: z.string() })).optional(),
  shares: z.object({ public: shares.optional(), private: shares.optional() }).optional(),
});

export async function verifiedFileChat(auth: MemberAuth, kind: Kind, write: boolean, signal: AbortSignal) {
  const chat = !automatedTurn(auth) && !auth.current?.attributes.eventRunId && await liveInternalSlackChat(auth).catch(() => null);
  if (!chat) throw new Error(`Slack ${kind === "canvas" ? "canvases" : "Lists"} require a verified member in an internal Slack chat.`);
  const prefix = kind === "canvas" ? "canvases" : "lists";
  const scopes = [prefix + ":read"];
  if (write) scopes.push(prefix + ":write");
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(SLACK_VERIFICATION_MS)]);
  if (!await requireScopes(chat.connection.botToken, scopes, deadline)) throw new Error(unavailableFile(kind));
  return chat;
}
export type Chat = Awaited<ReturnType<typeof verifiedFileChat>>;

// Check the person and the audience separately. Bot access alone proves neither.
export async function accessibleFile(chat: Chat, kind: Kind, id: string, raw: unknown, signal: AbortSignal) {
  const unavailable = unavailableFile(kind);
  const file = slackFile.safeParse(raw).data;
  if (!file || (file.id && file.id !== id) || (kind === "list" ? file.filetype !== "list" :
      file.filetype !== "quip" && file.mimetype !== "application/vnd.slack-docs")) {
    throw new Error(unavailable);
  }
  const { slackUserId, channelId, teamId, connection: { botToken } } = chat;
  const level = (value?: string) => value === "write" ? 2 : value === "none" ? 0 : 1;
  const workspace = file.org_or_workspace_access === "write" ? 2 : file.org_or_workspace_access === "read" ? 1 : 0;
  let visible = chat.audience === "direct" || (kind === "canvas" && chat.canvas?.id === id) || workspace > 0;
  let access = file.user === slackUserId ? 2 : workspace;
  for (const user of file.dm_mpdm_users_with_file_access ?? []) {
    if (user.user_id === slackUserId) access = Math.max(access, level(user.access));
  }
  const channels = new Set<string>();
  const privateChannels = new Map<string, number>();
  let foreign = !!file.teams_shared_with?.some(team => team !== teamId);
  for (const visibility of ["public", "private"] as const) {
    for (const [channel, entries] of Object.entries(file.shares?.[visibility] ?? {})) {
      for (const entry of entries) {
        channels.add(channel);
        if (entry.team_id && entry.team_id !== teamId) foreign = true;
        if (entry.access === "none") continue;
        if (channel === channelId) visible = true;
        if (visibility === "public" && entry.team_id === teamId) {
          visible = true;
          access = Math.max(access, level(entry.access));
        } else if (visibility === "private" && /^[CG][A-Z0-9]+$/.test(channel)) {
          privateChannels.set(channel, Math.max(privateChannels.get(channel) ?? 0, level(entry.access)));
        }
      }
    }
  }
  if (!visible) throw new Error(unavailable);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(SLACK_VERIFICATION_MS)]);
  // Check this room first, then at most five other private channels or group DMs.
  const others = [...privateChannels.keys()].filter(channel => channel !== channelId).slice(0, 5);
  for (const channel of [channelId, ...others]) {
    const grant = privateChannels.get(channel);
    if (grant && grant > access && await slackChannelHasMember(botToken, channel, slackUserId, deadline)) access = grant;
  }
  if (!access) throw new Error(unavailable);
  // A local team_id doesn't rule out Slack Connect. Unknown rooms cannot authorize a write.
  let canEdit = access === 2 && !foreign;
  channels.delete(channelId);
  for (const channel of channels) {
    if (!canEdit) break;
    const { audience } = await readSlackRoom(botToken, channel, deadline);
    canEdit = audience !== "external" && audience !== "unknown";
  }
  return { title: file.title, permalink: file.permalink, canEdit };
}
