import { db } from "@waka/db";

import { teamsVerificationDeadline } from "@/agent/lib/teams-channel-members";
import { installedTeamsHandle, validService } from "@/agent/lib/teams-directory";
import { readTeamsDownloadTicket, teamsDownloadKey, teamsDownloadPath } from "@/agent/lib/teams-download";
import { teamsProfileMatchesUser, teamsRoster } from "@/agent/lib/teams-member";
import { workspaceBlobStore } from "@/lib/api/blob-runtime";
import { requireOrgMember } from "@/lib/api/org-context";
import { loginHref } from "@/lib/auth/post-auth-destination";
import { readTeamsSettings, teamsEnabled } from "@/lib/teams-config";

const privateHeaders = { "cache-control": "private, no-store", "referrer-policy": "no-referrer" };
const unavailable = () => new Response(null, { status: 404, headers: privateHeaders });

export async function GET(request: Request, { params }: { params: Promise<{ ticket: string }> }) {
  const { ticket } = await params;
  const settings = readTeamsSettings();
  const file = readTeamsDownloadTicket(ticket);
  if (!settings || !file) return unavailable();
  const actor = await requireOrgMember(request, file.orgId);
  if (!actor.ok) {
    if (actor.status === 401) return new Response(null, {
      status: 303, headers: { ...privateHeaders, location: loginHref(teamsDownloadPath(ticket)) },
    });
    return unavailable();
  }
  if (!await teamsEnabled(file.orgId)) return unavailable();
  const installation = { id: file.installation, organizationId: file.orgId, teamsTenantId: file.tenant, botId: file.botId };
  const link = await db.query.teamsConnection.findFirst({ where: installation, columns: { serviceUrl: true } });
  if (!link?.serviceUrl || !validService(link.serviceUrl)) return unavailable();
  const timeout = teamsVerificationDeadline(file.scope, request.signal);
  const target = installedTeamsHandle(settings, {
    tenantId: file.tenant, conversationId: file.room, conversationType: file.scope,
    bot: { id: file.botId }, serviceUrl: link.serviceUrl,
  }, timeout);
  const roster = await teamsRoster(target, file.room, file.tenant, file.botId, timeout).catch(() => null);
  if (!roster?.length || timeout.aborted) return unavailable();
  // Re-read local access after the Connector round trip; disconnect or removal revokes an old link.
  const [member, current] = await Promise.all([
    db.query.member.findFirst({
      where: { organizationId: file.orgId, userId: actor.actor.userId }, columns: { id: true },
      with: { user: { columns: { email: true, emailVerified: true } } },
    }),
    db.query.teamsConnection.findFirst({ where: { ...installation, serviceUrl: link.serviceUrl }, columns: { id: true } }),
  ]);
  if (!member || !current || !roster.some(person => teamsProfileMatchesUser(person, member.user))) return unavailable();
  const stored = await workspaceBlobStore().objects().openStream(teamsDownloadKey(file), request.signal);
  if (!stored) return unavailable();
  const name = encodeURIComponent(file.filename).replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return new Response(stored.body, { headers: {
    ...privateHeaders, "content-type": "application/octet-stream", "x-content-type-options": "nosniff",
    "content-disposition": `attachment; filename*=UTF-8''${name}`,
    ...(stored.size !== undefined && { "content-length": String(stored.size) }),
  } });
}
