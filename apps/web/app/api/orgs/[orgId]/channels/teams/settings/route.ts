import { db } from "@waka/db";
import { z } from "zod";

import { saveTeamsChannelModel, teamsChannelRooms } from "@/agent/lib/teams-rooms";
import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { sameTeamsOrganization } from "@/lib/api/teams-oauth";
import { paidModelsLocked, requiresPaidModel } from "@/lib/model-access";
import { isAllowedModelId, selectableModels } from "@/lib/model-catalog";
import { usesModelEndpoint } from "@/lib/model-endpoint";
import { readTeamsAccess, saveTeamsAccess, teamsAccessPatch } from "@/lib/teams-access";
import { teamsAppOrigin, teamsOffered } from "@/lib/teams-config";
import type { TeamsSettings } from "@/lib/teams-settings-view";

type Params = { params: Promise<{ orgId: string }> };

const patch = z.union([teamsAccessPatch, z.strictObject({
  connectionId: z.string().min(1), channelId: z.string().min(1).max(500), defaultModel: z.string().nullable(),
})]);

async function connected(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const link = await db.query.teamsConnection.findFirst({ where: { organizationId: orgId }, columns: { id: true } });
  if (!link || !await teamsOffered(orgId)) return json({ error: "not_found" }, 404);
  return { actor: ctx.actor, connectionId: link.id };
}

export async function GET(request: Request, params: Params) {
  const admin = await connected(request, params);
  if (admin instanceof Response) return admin;
  const { actor, connectionId } = admin;
  const locked = await paidModelsLocked(actor.organizationId);
  // Access lists stay editable when Teams does not return its channels.
  const [access, channels] = await Promise.all([
    readTeamsAccess(connectionId), teamsChannelRooms(actor.organizationId, AbortSignal.timeout(15_000), locked).catch(() => null),
  ]);
  return Response.json({ connectionId, access, channels, catalog: [...selectableModels(process.env, locked)] } satisfies TeamsSettings, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function PATCH(request: Request, params: Params) {
  const origin = teamsAppOrigin();
  if (!origin || request.headers.get("origin") !== origin) return json({ error: "forbidden" }, 403);
  const admin = await connected(request, params);
  if (admin instanceof Response) return admin;
  const { actor } = admin;
  if (!await sameTeamsOrganization(request, actor.organizationId, actor.userId)) return json({ error: "forbidden" }, 403);
  const input = patch.safeParse(await request.json().catch(() => null)).data;
  if (!input) return json({ error: "invalid_request" }, 400);
  if (input.connectionId !== admin.connectionId) return json({ error: "connection_changed" }, 409);
  let result;
  if ("emails" in input) {
    result = await saveTeamsAccess(actor, input);
  } else {
    const { channelId, connectionId, defaultModel } = input;
    if (usesModelEndpoint(process.env)) return json({ error: "single_model_endpoint" }, 409);
    if (defaultModel !== null && !isAllowedModelId(defaultModel, process.env)) return json({ error: "invalid_request" }, 400);
    const locked = await paidModelsLocked(actor.organizationId);
    if (locked && requiresPaidModel(defaultModel)) return json({ error: "paid_plan_required" }, 403);
    const channels = await teamsChannelRooms(actor.organizationId, AbortSignal.timeout(15_000), locked).catch(() => null);
    if (!channels) return json({ error: "teams_channels_unavailable" }, 502);
    const channel = channels.find(item => item.id === channelId);
    if (!channel) return json({ error: "invalid_channel" }, 400);
    result = await saveTeamsChannelModel(actor, { connectionId, channelId, teamId: channel.teamId, defaultModel });
  }
  if (result === "paid_plan_required") return json({ error: result }, 403);
  if (result === "forbidden") return json({ error: "forbidden_role" }, 403);
  if (result === "stale") return json({ error: "connection_changed" }, 409);
  return json({ ok: true });
}
