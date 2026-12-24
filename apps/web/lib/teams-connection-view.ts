import { z } from "zod";

import type { TranslationKey } from "@/lib/i18n";

const status = z.object({
  configured: z.boolean(), connected: z.boolean(), installed: z.boolean().default(false), canManage: z.boolean(),
  allowAutoJoin: z.boolean().default(true),
  externalRooms: z.boolean().default(false), allowExternalConnections: z.boolean().default(false),
  fileReadConfigured: z.boolean().default(false), fileReadEnabled: z.boolean().default(false),
  connectedAt: z.string().nullable(), connectionId: z.string().nullable(),
  tenantId: z.string().nullable(), createdBy: z.string().nullable(),
  chatUrl: z.string().nullable().default(null), storeUrl: z.string().nullable().default(null),
});

export type TeamsConnection = z.infer<typeof status>;

export function parseTeamsConnection(body: unknown): TeamsConnection | null {
  return status.safeParse(body).data ?? null;
}

/** What `?teams=<result>` says after returning from Microsoft sign-in. Nothing when it worked. */
export function teamsLoginError(result: string | null): TranslationKey | undefined {
  if (!result || result === "connected" || result === "files_enabled") return;
  if (result === "files_denied") return "teamsFileReadDenied";
  if (result === "files_failed") return "teamsFileReadFailed";
  if (result === "conflict") return "teamsConflict";
  if (result === "admin_required" || result === "forbidden") return "teamsAdminRequired";
  if (result === "tenant_not_allowed") return "teamsTenantNotAllowed";
  if (result === "denied") return "teamsCancelled";
  return "teamsLoginFailed";
}

/**
 * The Teams part of the setup page: connect the Microsoft organization, get the app, then wait for Teams to report it.
 * `ask`: only a Waka admin can connect.
 */
export function teamsSetupStage(connection: Pick<TeamsConnection, "connected" | "installed" | "canManage">) {
  if (connection.installed) return "installed";
  if (connection.connected) return "install";
  return connection.canManage ? "connect" : "ask";
}
