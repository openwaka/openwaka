import { db, sniffContentType } from "@waka/db";
import type { MessagePart } from "eve/channels";
import type { TeamsAttachment } from "eve/channels/teams";
import { z } from "zod";

import { cleanUploadName } from "../../lib/api/chat-upload";
import { CHAT_UPLOAD_MAX_FILES, TEAMS_FILES_MAX_BYTES } from "@waka/protocol/chat-upload-limits";
import { readTeamsGraphSettings } from "../../lib/teams-config";
import { readTeamsFile } from "./teams-files";
import { graphThrottled, graphToken } from "./teams-graph-auth";

const identifier = z.string().regex(/^[a-zA-Z0-9!_-]+$/);
const item = z.object({
  id: identifier, name: z.string().min(1), file: z.object({}), parentReference: z.object({ driveId: identifier }),
  remoteItem: z.never().optional(), deleted: z.never().optional(),
});
const permission = z.object({
  link: z.object({
    scope: z.literal("organization"), type: z.enum(["view", "edit"]), webUrl: z.string(),
    preventsDownload: z.literal(false).optional(),
  }),
  roles: z.array(z.string()), expirationDateTime: z.string().nullish(), hasPassword: z.literal(false).optional(),
});

function sharePoint(url: string) {
  return /^https:\/\/[a-z0-9-]+\.sharepoint\.com\/[^\\#\s]+$/i.test(url) && URL.parse(url);
}

// Use the permission for the exact share, not any other grant on the same item.
// Listing all permissions on the item can omit webUrl for app-only readers.
export function sharedWithOrganization(body: unknown, url: string) {
  const grant = permission.safeParse(body).data;
  return !!grant && grant.link.webUrl === url &&
    grant.roles.some(role => role === "read" || role === "write") &&
    (grant.expirationDateTime == null || Date.parse(grant.expirationDateTime) > Date.now() + 30_000);
}

export function teamsShareLinks(text: string) {
  return [...new Set(text.split(/\s+/).filter(url =>
    /^https:\/\/[a-z0-9-]+\.sharepoint\.com\/:[a-z]:\//i.test(url) && sharePoint(url)))].map(contentUrl => ({
    contentType: "reference", contentUrl,
  }));
}

export async function graphEnabled(installation: string, tenant: string, appId: string) {
  if (readTeamsGraphSettings()?.appId !== appId) return false;
  return !!await db.query.teamsConnection.findFirst({
    where: { id: installation, teamsTenantId: tenant, graphFilesAppId: appId }, columns: { id: true },
  });
}

export async function graphRoomFiles(installation: string, tenant: string, files: TeamsAttachment[], text: string) {
  const settings = readTeamsGraphSettings();
  if (!settings || !files.length || files.length > CHAT_UPLOAD_MAX_FILES ||
      !files.every(file => file.contentType === "reference" && file.contentUrl && sharePoint(file.contentUrl)) ||
      !await graphEnabled(installation, tenant, settings.appId)) return;
  const signal = AbortSignal.timeout(30_000);
  const token = await graphToken(tenant);
  const get = async (path: string) => {
    if (graphThrottled(tenant)) throw new Error("Teams file reading throttled");
    const response = await fetch("https://graph.microsoft.com/v1.0/" + path, {
      headers: { authorization: "Bearer " + token }, signal, redirect: "manual", cache: "no-store", credentials: "omit",
    });
    graphThrottled(tenant, response);
    return response;
  };
  const metadata = async (path: string) => {
    const response = await get(path);
    if (response.status === 200) return response.json();
    await response.body?.cancel();
    throw new Error("Teams file metadata unavailable");
  };

  const parts: MessagePart[] = text ? [{ type: "text", text }] : [];
  let remaining = TEAMS_FILES_MAX_BYTES;
  for (const file of files) {
    const url = file.contentUrl!;
    const share = "u!" + Buffer.from(url).toString("base64url");
    const resource = item.parse(await metadata("shares/" + share + "/driveItem?$select=id,name,file,parentReference,remoteItem,deleted"));
    const path = "drives/" + resource.parentReference.driveId + "/items/" + resource.id;
    if (!sharedWithOrganization(await metadata("shares/" + share + "/permission"), url) ||
        !await graphEnabled(installation, tenant, settings.appId)) return;
    const redirect = await get(path + "/content");
    await redirect.body?.cancel();
    const location = redirect.headers.get("location");
    if (redirect.status !== 302 || !location || !sharePoint(location) || new URL(location).origin !== new URL(url).origin) return;
    // The short-lived URL is already authenticated. Never forward the Graph bearer.
    const response = await fetch(location, { signal, redirect: "error", credentials: "omit", cache: "no-store" });
    graphThrottled(tenant, response);
    const data = await readTeamsFile(response, remaining);
    if (!data) return;
    remaining -= data.length;
    parts.push({ type: "file", filename: cleanUploadName(resource.name), mediaType: sniffContentType(data), data });
  }
  return { parts, appId: settings.appId };
}
