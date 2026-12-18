export type TeamsSettings = { allowTeamAccountsInChannels: boolean; allowExternalChannels: boolean };
export type TeamsConnection = TeamsSettings & {
  configured: boolean;
  connected: boolean;
  tenantName: string | null;
  connectedAt: string | null;
  canManage: boolean;
  openUrl: string | null;
  manifestUrl: string | null;
  storeInstallUrl: string | null;
};

const text = (value: unknown) => typeof value === "string" && value.trim() ? value : null;
const store = /^https:\/\/teams\.microsoft\.com\/l\/app\/[\w-]+$/;
const chat = /^https:\/\/teams\.microsoft\.com\/l\/chat\/0\/0\?users=28:[\w-]+$/;
const manifest = /^\/api\/orgs\/[\w%.-]+\/channels\/teams\/manifest$/;

export function parseTeamsConnection(body: unknown): TeamsConnection | null {
  if (!body || typeof body !== "object") return null;
  const { configured, connected, tenantName, connectedAt, canManage, openUrl, manifestUrl, storeInstallUrl,
    allowTeamAccountsInChannels, allowExternalChannels } = body as Record<string, unknown>;
  if (typeof configured !== "boolean" || typeof connected !== "boolean" || typeof canManage !== "boolean" ||
      typeof allowTeamAccountsInChannels !== "boolean" || typeof allowExternalChannels !== "boolean") return null;
  return {
    configured, connected, canManage, allowTeamAccountsInChannels, allowExternalChannels,
    tenantName: connected ? text(tenantName) : null,
    connectedAt: connected ? text(connectedAt) : null,
    openUrl: configured && connected && typeof openUrl === "string" && (chat.test(openUrl) || store.test(openUrl)) ? openUrl : null,
    manifestUrl: configured && canManage && typeof manifestUrl === "string" && manifest.test(manifestUrl) ? manifestUrl : null,
    storeInstallUrl: configured && canManage && typeof storeInstallUrl === "string" && store.test(storeInstallUrl) ? storeInstallUrl : null,
  };
}

export function parseTeamsBindCode(body: unknown) {
  if (!body || typeof body !== "object") return null;
  const { code, expiresAt } = body as Record<string, unknown>;
  return typeof code === "string" && /^TEAMS(?:-[A-Z0-9]{4}){4}$/.test(code) &&
    typeof expiresAt === "string" && Number.isFinite(Date.parse(expiresAt)) ? { code, expiresAt } : null;
}
