import { randomUUID } from "node:crypto";
import { db, openChannelSecret, sealChannelSecret, type ObjectStore } from "@waka/db";
import type { TeamsAttachment } from "eve/channels/teams";
import { z } from "zod";

import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { readTeamsSettings } from "../../lib/teams-config";
import { verifiedTeamsConversation } from "./teams-directory";

const download = z.object({
  purpose: z.literal("teams-room-file"),
  orgId: z.string().min(1),
  installation: z.string().min(1),
  tenant: z.string().min(1),
  room: z.string().min(1),
  scope: z.enum(["channel", "groupChat"]),
  botId: z.string().min(1),
  serviceUrl: z.string().optional(),
  filename: z.string().min(1),
  expiresAt: z.number().int().positive(),
  fileId: z.uuid(),
});
type Download = z.infer<typeof download>;

// Outside team/ and member/: a workspace edit cannot replace a previously delivered file.
export function teamsDownloadKey(file: Download) {
  return file.orgId + "/teams-downloads/" + file.expiresAt + "/" + file.fileId;
}

// Expiry sorts first in the key. Sweep a bounded batch on each subsequent delivery.
async function purgeExpired(objects: ObjectStore, orgId: string, now: number) {
  const prefix = orgId + "/teams-downloads/";
  const expired: string[] = [];
  for await (const entry of objects.list(prefix, { limit: 100 })) {
    if (Number(entry.key.slice(prefix.length).split("/")[0]) > now) break;
    expired.push(entry.key);
  }
  if (expired.length) await objects.deleteMany(expired);
}

export function teamsDownloadPath(ticket: string) {
  return "/api/teams/files/" + encodeURIComponent(ticket);
}

export async function teamsDownloadCard(input: {
  orgId: string; userId: string; attrs: Record<string, unknown>;
  file: { filename: string; data: Buffer }; signal: AbortSignal;
}): Promise<TeamsAttachment> {
  const { orgId, userId, attrs, file, signal } = input;
  const settings = readTeamsSettings();
  const member = await db.query.member.findFirst({ where: { organizationId: orgId, userId }, columns: { id: true } });
  const room = settings && member && await verifiedTeamsConversation(orgId, userId, attrs, signal);
  if (!settings || !room || room.scope === "personal") throw new Error("Teams room is unavailable.");
  const filename = file.filename.replace(/[/\\\p{Cc}]/gu, "_") || "download";
  const now = Date.now();
  const share = download.parse({ ...room, purpose: "teams-room-file", orgId, filename,
    fileId: randomUUID(), expiresAt: now + 7 * 86_400_000 });
  const objects = workspaceBlobStore().objects();
  await purgeExpired(objects, orgId, now);
  const ticket = sealChannelSecret(JSON.stringify(share));
  await objects.put(teamsDownloadKey(share), file.data, { signal });
  return {
    contentType: "application/vnd.microsoft.card.hero",
    content: { buttons: [{ type: "openUrl", title: filename, value: new URL(teamsDownloadPath(ticket), settings.appOrigin).href }] },
  };
}

export function readTeamsDownloadTicket(ticket: string) {
  if (!/^v1:[A-Za-z0-9_-]+$/.test(ticket)) return null;
  try {
    const file = download.parse(JSON.parse(openChannelSecret(ticket)));
    return file.expiresAt > Date.now() ? file : null;
  } catch {
    return null;
  }
}
