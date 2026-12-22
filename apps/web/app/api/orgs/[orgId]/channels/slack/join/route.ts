import { db, openChannelSecret } from "@waka/db";
import { callSlackApi } from "eve/channels/slack";
import { z } from "zod";

import { slackAudience, verificationApi } from "@/agent/lib/slack-channel-meta";
import { captureProductEvent } from "@/lib/analytics/product-server";
import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { invalidateSlackConnections } from "@/lib/slack-connection";

type Params = { params: Promise<{ orgId: string }> };
const channelId = /^C[A-Z0-9]{4,32}$/;
const selection = z.object({
  channelIds: z.array(z.string().regex(channelId)).min(1).max(50).refine(ids => new Set(ids).size === ids.length),
});

async function admin(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const row = await db.query.slackConnection.findFirst({ where: { organizationId: orgId } });
  if (!row) return json({ error: "slack_not_connected" }, 404);
  return {
    orgId, userId: ctx.actor.userId, workspaceName: row.slackTeamName,
    botToken: openChannelSecret(row.botTokenSealed),
    installUrl: `/api/orgs/${encodeURIComponent(orgId)}/channels/slack/install`,
  };
}

type PublicChannel = {
  id: string; name: string; isExternal: boolean; isMember: boolean; topic: string; numMembers: number;
};

async function publicChannels(botToken: string) {
  const channels = new Map<string, PublicChannel>();
  const seen = new Set<string>();
  const api = verificationApi(AbortSignal.timeout(10_000));
  let cursor = "";
  do {
    seen.add(cursor);
    const page = await callSlackApi({ botToken, api, operation: "conversations.list",
      body: { exclude_archived: true, types: "public_channel", limit: 200, cursor } });
    if (page.error === "missing_scope") return { channels: [], missingScope: true };
    if (!page.ok || !Array.isArray(page.channels)) throw new Error("Slack channel list unavailable");
    for (const room of page.channels) {
      if (!room || !channelId.test(room.id) || !room.name || room.is_private !== false ||
          room.is_archived || room.is_im || room.is_mpim || room.is_group) continue;
      const audience = slackAudience(room, room.id);
      if (audience !== "public" && audience !== "external") continue;
      channels.set(room.id, {
        id: room.id, name: room.name, isMember: room.is_member === true, isExternal: audience === "external",
        numMembers: room.num_members ?? 0, topic: room.topic?.value ?? "",
      });
      if (channels.size === 500) break;
    }
    const next = (page.response_metadata as { next_cursor?: unknown } | undefined)?.next_cursor;
    cursor = typeof next === "string" ? next : "";
  } while (cursor && !seen.has(cursor) && seen.size < 10 && channels.size < 500);
  return { channels: [...channels.values()].sort((a, b) => a.name.localeCompare(b.name)), missingScope: false };
}

export async function GET(request: Request, params: Params) {
  const actor = await admin(request, params);
  if (actor instanceof Response) return actor;
  const { workspaceName, installUrl, botToken } = actor;
  const list = await publicChannels(botToken).catch(() => null);
  if (!list) return json({ error: "slack_channels_unavailable" }, 502);
  return json({ workspaceName, installUrl, ...list });
}

export async function POST(request: Request, params: Params) {
  const actor = await admin(request, params);
  if (actor instanceof Response) return actor;
  const parsed = selection.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_channels" }, 400);

  // A C prefix alone does not prove a channel is still public.
  const { botToken, installUrl, orgId, userId } = actor;
  const list = await publicChannels(botToken).catch(() => null);
  if (!list) return json({ error: "slack_channels_unavailable" }, 502);
  const joined: string[] = [];
  const alreadyIn: string[] = [];
  const failed: { id: string; error: string }[] = [];
  let missingScope = list.missingScope;
  const remaining = parsed.data.channelIds.filter(id => {
    if (missingScope) return false;
    const room = list.channels.find(room => room.id === id);
    if (!room) failed.push({ id, error: "unavailable" });
    else if (room.isMember) alreadyIn.push(id);
    else return true;
    return false;
  });
  const api = verificationApi(AbortSignal.timeout(20_000));
  async function join(id: string) {
    try {
      const result = await callSlackApi({ botToken, api, operation: "conversations.join", body: { channel: id } });
      if (result.error === "missing_scope") missingScope = true;
      else if (result.error === "already_in_channel" || result.warning === "already_in_channel") alreadyIn.push(id);
      else if (result.ok) joined.push(id);
      else failed.push({ id, error: typeof result.error === "string" && /^[a-z_]{1,50}$/.test(result.error) ? result.error : "failed" });
    } catch {
      failed.push({ id, error: "request_failed" });
    }
  }
  // Probe one channel first so a legacy installation makes just one denied call.
  if (remaining.length) await join(remaining.shift()!);
  while (remaining.length && !missingScope) await Promise.all(remaining.splice(0, 5).map(join));
  if (joined.length || alreadyIn.length) invalidateSlackConnections();
  captureProductEvent("waka_slack_channels_joined", { orgId, userId }, {
    joined_count: joined.length, existing_count: alreadyIn.length, failed_count: failed.length, missing_scope: missingScope,
  });
  return json({ joined, alreadyIn, failed, missingScope, ...(missingScope && { installUrl }) });
}
