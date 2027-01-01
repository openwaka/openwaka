import { z } from "zod";
import { API_VERSIONS } from "../api/versioning";
import { applicationLine, applicationRegion, applicationSchema, applicationSourcePage, requireOtherText } from "../early-access-form";

export const PlatformErrorSchema = z.union([
  z.object({
    error: z.enum(["unauthorized", "not_found", "internal_error", "organization_not_found", "grant_not_found",
      "invalid_grant_id", "grant_conflict", "grant_not_revocable", "trial_paid", "trial_active", "trial_offer_changed"]),
  }).strict(),
  z.object({ error: z.literal("invalid_request"), message: z.string().optional() }).strict(),
  z.object({
    error: z.literal("unsupported_api_version"),
    requested: z.string(),
    supported: z.array(z.enum(API_VERSIONS)),
    latest: z.enum(API_VERSIONS),
  }).strict(),
]);
export type PlatformError = z.infer<typeof PlatformErrorSchema>;

const timestamp = z.iso.datetime();
const micros = z.string().regex(/^-?\d+$/);
// wholeCredits can exceed Number.MAX_SAFE_INTEGER for a large stored balance.
const wholeCredits = z.number().refine(Number.isInteger);

export const PlatformOrganizationSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  createdAt: timestamp,
  memberCount: z.int().nonnegative(),
  plan: z.string(),
  subscriptionStatus: z.string().nullable(),
  balanceCredits: wholeCredits,
  balanceMicros: micros,
}).strict();
export type PlatformOrganizationSummary = z.infer<typeof PlatformOrganizationSummarySchema>;

export const PlatformMemberOrganizationSummarySchema = PlatformOrganizationSummarySchema.extend({ memberRole: z.string() });
export type PlatformMemberOrganizationSummary = z.infer<typeof PlatformMemberOrganizationSummarySchema>;

function decodeCursor(value: string) {
  const decoded = Buffer.from(value, "base64url");
  if (decoded.toString("base64url") !== value) return null;
  const text = decoded.toString();
  const separator = text.indexOf("\n");
  if (separator === -1) return null;
  const timestamp = text.slice(0, separator);
  const id = text.slice(separator + 1);
  const createdAt = new Date(timestamp);
  if (!id || id.includes("\0") || !Number.isFinite(createdAt.getTime()) || createdAt.toISOString() !== timestamp) return null;
  return { createdAt, id };
}

const paginatedOrganizationsQuery = z.object({
  q: z.string().trim().min(1).max(100).optional(),
  limit: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(100)).default(20),
  cursor: z.string().transform((value, ctx) => {
    const cursor = decodeCursor(value);
    if (cursor) return cursor;
    ctx.addIssue({ code: "custom", message: "Invalid organization cursor" });
    return z.NEVER;
  }).optional(),
}).strict();
// Email lookup returns every membership. Older callers can supply pagination fields that this mode ignores.
const memberOrganizationsQuery = z.object({
  email: z.string().trim().min(1),
  limit: z.string().optional(),
  cursor: z.string().optional(),
}).strict();
export const ListPlatformOrganizationsQuerySchema = z.union([memberOrganizationsQuery, paginatedOrganizationsQuery]);
export type ListPlatformOrganizationsQuery = z.infer<typeof ListPlatformOrganizationsQuerySchema>;

export const ListPlatformOrganizationsResponseSchema = z.union([
  z.object({ organizations: z.array(PlatformOrganizationSummarySchema), nextCursor: z.string().nullable() }).strict(),
  z.object({ organizations: z.array(PlatformMemberOrganizationSummarySchema), nextCursor: z.null() }).strict(),
]);
export type ListPlatformOrganizationsResponse = z.infer<typeof ListPlatformOrganizationsResponseSchema>;

export const PlatformCreditGrantSchema = z.object({
  id: z.string(),
  organizationId: z.string(),
  source: z.string(),
  credits: wholeCredits,
  amountMicros: micros,
  remainingMicros: micros,
  remainingCredits: wholeCredits,
  expiresAt: timestamp.nullable(),
  createdAt: timestamp,
  status: z.enum(["active", "spent", "expired"]),
}).strict();
export type PlatformCreditGrant = z.infer<typeof PlatformCreditGrantSchema>;

export const GetPlatformOrganizationResponseSchema = z.object({
  organization: PlatformOrganizationSummarySchema,
  members: z.array(z.object({
    userId: z.string(), email: z.string(), name: z.string(), role: z.string(), joinedAt: timestamp,
  }).strict()),
  recentGrants: z.array(PlatformCreditGrantSchema),
  teamTrial: z.object({
    offerCredits: z.int().positive().nullable(),
    current: z.object({ id: z.string(), credits: wholeCredits, remainingCredits: wholeCredits, expiresAt: timestamp }).strict().nullable(),
  }).strict().optional(),
}).strict();
export type GetPlatformOrganizationResponse = z.infer<typeof GetPlatformOrganizationResponseSchema>;

export const GetPlatformGrantResponseSchema = z.object({ grant: PlatformCreditGrantSchema }).strict();
export type GetPlatformGrantResponse = z.infer<typeof GetPlatformGrantResponseSchema>;

const zonedTimestamp = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/i;

function isFutureCalendarTimestamp(value: string) {
  if (!zonedTimestamp.test(value) || !(Date.parse(value) > Date.now())) return false;
  // Date.parse rolls an impossible day into the next month. Compare the local calendar day before applying its offset.
  const day = value.slice(0, 10);
  return new Date(day).toISOString().slice(0, 10) === day;
}

export const PutPlatformGrantBodySchema = z.object({
  organizationId: z.string().refine((id) => id.trim().length > 0, "Expected a non-empty organization ID"),
  credits: z.int().min(1).max(1_000_000),
  expiresAt: z.string().refine(isFutureCalendarTimestamp, "Expected a future timestamp with a valid date and time zone").nullable(),
}).strict();
export type PutPlatformGrantBody = z.infer<typeof PutPlatformGrantBodySchema>;
export const PutPlatformGrantResponseSchema = GetPlatformGrantResponseSchema.extend({ created: z.boolean() });
export type PutPlatformGrantResponse = z.infer<typeof PutPlatformGrantResponseSchema>;

export const RevokePlatformGrantBodySchema = z.object({}).strict();
export type RevokePlatformGrantBody = z.infer<typeof RevokePlatformGrantBodySchema>;
export const RevokePlatformGrantResponseSchema = GetPlatformGrantResponseSchema.extend({
  revoked: z.boolean(), revokedMicros: micros, revokedCredits: wholeCredits,
});
export type RevokePlatformGrantResponse = z.infer<typeof RevokePlatformGrantResponseSchema>;

const EarlyAccessStatusSchema = z.enum(["pending", "approved", "declined"]);
export const ListPlatformEarlyAccessQuerySchema = z.object({
  status: EarlyAccessStatusSchema.default("pending"),
  q: z.string().trim().max(200).default(""),
  cursor: z.string().max(1000).transform((value, ctx) => {
    const cursor = decodeCursor(value);
    if (cursor) return cursor;
    ctx.addIssue({ code: "custom", message: "Invalid application cursor" });
    return z.NEVER;
  }).optional(),
}).strict();
const PlatformEarlyAccessApplicationSchema = z.object({
  id: z.string(), email: z.string(), company: z.string(), role: z.string(), companySize: z.string(), companyKind: z.string(),
  chatApps: z.array(z.string()), tools: z.array(z.string()), firstTask: z.string(), locale: z.string(), sourcePage: z.string(),
  contactApp: z.string().nullable(), contactHandle: z.string().nullable(), website: z.string().nullable(),
  /** Where the application was sent from. Null when unknown. */
  region: z.string().nullable(),
  /** Alpha-2 codes, or only "global". Empty when not answered. */
  targetMarkets: z.array(z.string()),
  status: EarlyAccessStatusSchema, createdAt: timestamp, reviewedAt: timestamp.nullable(),
  approvalEmailSentAt: timestamp.nullable(), expiresAt: timestamp.nullable(), deletesAt: timestamp.nullable(), claimedAt: timestamp.nullable(),
  organization: z.object({ id: z.string(), name: z.string() }).strict().nullable(),
  existingAccount: z.boolean(), hadCredits: z.boolean(),
  /** Another application, in any state, came from the same address under a different `+tag`. */
  sameAddressApplied: z.boolean(),
}).strict();
export type PlatformEarlyAccessApplication = z.infer<typeof PlatformEarlyAccessApplicationSchema>;
export const ListPlatformEarlyAccessResponseSchema = z.object({
  applications: z.array(PlatformEarlyAccessApplicationSchema), nextCursor: z.string().nullable(), pendingCount: z.number().int().nonnegative(),
}).strict();
export type ListPlatformEarlyAccessResponse = z.infer<typeof ListPlatformEarlyAccessResponseSchema>;
export const GetPlatformEarlyAccessResponseSchema = z.object({ application: PlatformEarlyAccessApplicationSchema }).strict();
export type GetPlatformEarlyAccessResponse = z.infer<typeof GetPlatformEarlyAccessResponseSchema>;
export const ReviewPlatformEarlyAccessBodySchema = z.object({
  action: z.enum(["approve", "decline", "resend"]), expectedStatus: EarlyAccessStatusSchema,
  /** The `createdAt` the reviewer last read. Every accepted submission changes it, so a decision never applies to unseen answers. */
  expectedCreatedAt: timestamp.transform(value => Date.parse(value)).optional(),
}).strict();
export const ReviewPlatformEarlyAccessResponseSchema = z.object({
  application: PlatformEarlyAccessApplicationSchema, emailSent: z.boolean(),
}).strict();
export type ReviewPlatformEarlyAccessResponse = z.infer<typeof ReviewPlatformEarlyAccessResponseSchema>;
const PlatformEarlyAccessConflictSchema = z.object({
  error: z.literal("conflict"), application: PlatformEarlyAccessApplicationSchema,
}).strict();
export type PlatformEarlyAccessConflict = z.infer<typeof PlatformEarlyAccessConflictSchema>;

const answers = applicationSchema.shape;
export const CreatePlatformEarlyAccessRequestBodySchema = z.object({
  email: answers.email, company: answers.company, companyKind: z.enum(["saas", "ecommerce", "agency"]),
  website: z.hostname().max(253).nullable(), firstTask: answers.firstTask,
  contactApp: z.enum(["Slack", "WhatsApp", "Telegram"]), contactHandle: applicationLine.pipe(z.string().min(1)),
  locale: answers.locale, sourcePage: applicationSourcePage,
  role: answers.role.optional(), roleOther: answers.roleOther, companySize: answers.companySize.optional(),
  chatApps: answers.chatApps.optional(), chatAppsOther: answers.chatAppsOther,
  tools: answers.tools.optional(), toolsOther: answers.toolsOther,
  targetMarkets: answers.targetMarkets,
  /** The country of the service's visitor. This request's own headers describe the service's server. */
  region: applicationRegion.nullish(),
}).strict().superRefine(requireOtherText("role", "chatApps", "tools"));
export const GetPlatformEarlyAccessRequestQuerySchema = z.object({ email: answers.email }).strict();
export const PlatformEarlyAccessRequestResponseSchema = z.object({
  request: z.object({ status: EarlyAccessStatusSchema, claimed: z.boolean(), contactApp: z.string().nullable() }).strict().nullable(),
}).strict();
export type PlatformEarlyAccessRequestResponse = z.infer<typeof PlatformEarlyAccessRequestResponseSchema>;
