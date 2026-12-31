import { z } from "zod";
import { COUNTRY_CODES } from "./countries";
import { LOCALES } from "./locale";

export const APPLICATION_ROLES = ["founder", "marketing", "sales", "operations", "product", "other"] as const;
export const APPLICATION_SIZES = ["1-10", "11-50", "51-100", "101-500", "over-500"] as const;
export const APPLICATION_KINDS = ["saas", "ecommerce", "agency", "other-tech", "other"] as const;
export const APPLICATION_CHATS = ["Slack", "Microsoft Teams", "WhatsApp", "Telegram", "other"] as const;
export const APPLICATION_SOURCES = ["home", "pricing", "product", "solutions", "integrations", "templates", "playbooks", "slack", "teams", "docs", "store", "agency", "saas", "console", "direct", "other"] as const;
export const applicationSourcePage = z.string().transform(value => /^[a-z0-9-]{1,40}$/.test(value) ? value : "direct");
const COMMON_TOOLS = ["Gmail", "Google Calendar", "Outlook", "Google Drive", "Google Sheets", "Notion"];
const ROLE_TOOLS = {
  founder: ["Stripe", "QuickBooks", "Shopify", "HubSpot", "Google Analytics", "GitHub"],
  marketing: ["Google Ads", "Meta Ads", "Google Analytics", "Search Console", "Klaviyo", "Mailchimp", "LinkedIn"],
  sales: ["HubSpot", "Salesforce", "Attio", "LinkedIn", "Calendly", "Intercom"],
  operations: ["Shopify", "WooCommerce", "Stripe", "QuickBooks", "Airtable", "ClickUp", "Zendesk"],
  product: ["GitHub", "Linear", "Jira", "Figma", "PostHog", "Sentry"],
  other: ["Stripe", "QuickBooks", "Shopify", "HubSpot", "Airtable", "ClickUp"],
} satisfies Record<typeof APPLICATION_ROLES[number], string[]>;
const tools = new Set([...COMMON_TOOLS, ...Object.values(ROLE_TOOLS).flat(), "other"]);
/** One line of typed text, without control characters. */
export const applicationLine = z.string().refine(value => !/\p{Cc}/u.test(value), "Control characters are not allowed")
  .transform(value => value.replace(/\s+/gu, " ").trim()).pipe(z.string().max(200));
const other = applicationLine.default("");
/** Choosing "other" needs its text. */
export function requireOtherText(...fields: ("role" | "companyKind" | "chatApps" | "tools")[]) {
  return (value: Record<string, unknown>, ctx: z.RefinementCtx) => {
    for (const field of fields) {
      const chosen = value[field];
      const other = Array.isArray(chosen) ? chosen.includes("other") : chosen === "other";
      if (other && !value[`${field}Other`]) ctx.addIssue({ code: "custom", path: [`${field}Other`], message: "Required" });
    }
  };
}
export const MAX_TARGET_MARKETS = 50;
const markets = new Set(["global", ...COUNTRY_CODES]);
/** Countries and regions, or only "global". */
const applicationTargetMarkets = z.array(z.string().refine(value => markets.has(value))).max(MAX_TARGET_MARKETS)
  .refine(value => value.length === 1 || !value.includes("global")).transform(value => [...new Set(value)]);
/** Where an application was sent from. It comes from an IP database, so a code outside our list never refuses an application. */
export const applicationRegion = z.string().regex(/^[a-z]{2}$/i).transform(value => value.toUpperCase());
export const applicationIdentitySchema = z.object({
  email: z.email().max(254).transform(value => value.toLowerCase()),
  company: applicationLine.pipe(z.string().min(1)),
  role: z.enum(APPLICATION_ROLES), roleOther: other,
}).superRefine(requireOtherText("role"));
export const applicationSchema = applicationIdentitySchema.safeExtend({
  companySize: z.enum(APPLICATION_SIZES),
  companyKind: z.enum(APPLICATION_KINDS), companyKindOther: other,
  chatApps: z.array(z.enum(APPLICATION_CHATS)).min(1).max(5), chatAppsOther: other,
  tools: z.array(z.string().refine(value => tools.has(value))).min(1).max(tools.size), toolsOther: other,
  firstTask: z.string().transform(value => value.replace(/\r\n?/g, "\n"))
    .refine(value => !/\p{Cc}/u.test(value.replaceAll("\n", "")), "Control characters are not allowed")
    .pipe(z.string().trim().min(1).max(1000)),
  targetMarkets: applicationTargetMarkets.optional(),
  locale: z.enum(LOCALES), sourcePage: applicationSourcePage.default("direct"),
}).strict().superRefine(requireOtherText("companyKind", "chatApps", "tools"));
export type ApplicationInput = z.input<typeof applicationSchema>;

/** Keep selections from an earlier role immediately before Other. */
export function applicationTools(role: typeof APPLICATION_ROLES[number], selected: string[]) {
  return [...new Set([...COMMON_TOOLS, ...ROLE_TOOLS[role], ...selected.filter(value => value !== "other")]), "other"];
}
