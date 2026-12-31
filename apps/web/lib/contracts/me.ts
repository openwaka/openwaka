import { z } from "zod";

export const MeOrganizationSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: z.string(),
  logo: z.string().nullable(),
  timeZone: z.string().nullable(),
}).strict();
export type MeOrganization = z.infer<typeof MeOrganizationSchema>;

export const MeContextResponseSchema = z.object({
  userId: z.string(),
  orgId: z.string().nullable(),
  role: z.string().nullable(),
  organizations: z.array(MeOrganizationSchema),
  /** Whether this deployment accepts a new team now (lib/auth/team-limit.ts). */
  canCreateTeam: z.boolean(),
  /**
   * Present when the user, as this team's admin, still has setup's required steps to do (lib/api/setup-required.ts). Left
   * out otherwise: pages of the version before this field accept the response, and new pages accept that version's.
   */
  setupRequired: z.literal(true).optional(),
  /** Present, only when the page asks with `?goals=1`, while the team has Slack or the user has a goal: the menu shows Goals. */
  goals: z.literal(true).optional(),
  /** Present, only when the page asks with `?activity=1`, while the team's `activity` flag is on: the menu shows Activity. */
  activity: z.literal(true).optional(),
  /** Present, only when the page asks with `?unifiedGoals=1`, while the team's `unified-goals` flag is on. */
  unifiedGoals: z.literal(true).optional(),
  /** Only the new web navigation asks for the team’s plugin directory label. */
  pluginPreview: z.literal(true).optional(),
  /** Present only when the Waka app asks with `?user`. Web pages read the user from their session. */
  user: z.object({ name: z.string(), image: z.string().nullable() }).strict().optional(),
  /** Present, only when the Waka app asks with `?user`, while this deployment can notify it on an iPhone (lib/push.ts). */
  push: z.literal(true).optional(),
}).strict();
export type MeContextBody = z.infer<typeof MeContextResponseSchema>;

export const MeErrorSchema = z.object({ error: z.literal("unauthorized") }).strict();
export type MeError = z.infer<typeof MeErrorSchema>;
