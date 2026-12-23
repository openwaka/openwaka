import { z } from "zod";

const status = z.object({
  configured: z.boolean(), connected: z.boolean(), canManage: z.boolean(),
  allowAutoJoin: z.boolean().default(true),
  externalRooms: z.boolean().default(false), allowExternalConnections: z.boolean().default(false),
  fileReadConfigured: z.boolean().default(false), fileReadEnabled: z.boolean().default(false),
  connectedAt: z.string().nullable(), connectionId: z.string().nullable(),
  tenantId: z.string().nullable(), createdBy: z.string().nullable(),
});

export type TeamsConnection = z.infer<typeof status>;

export function parseTeamsConnection(body: unknown): TeamsConnection | null {
  return status.safeParse(body).data ?? null;
}
