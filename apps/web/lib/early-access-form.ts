import { z } from "zod";
import { COUNTRY_CODES } from "./countries";
import { LOCALES } from "./locale";

export const APPLICATION_ROLES = ["founder", "marketing", "sales", "operations", "product", "other"] as const;
export const APPLICATION_SIZES = ["1-10", "11-50", "51-100", "101-500", "over-500"] as const;
export const APPLICATION_KINDS = ["saas", "ecommerce", "agency", "other-tech", "other"] as const;
export const APPLICATION_CHATS = ["Slack", "Microsoft Teams", "WhatsApp", "Telegram", "other"] as const;
export const APPLICATION_SOURCES = ["home", "pricing", "product", "solutions", "integrations", "templates", "playbooks", "slack", "teams", "docs", "store", "agency", "saas", "console", "direct", "other"] as const;
export const applicationSourcePage = z.string().transform(value => /^[a-z0-9-]{1,40}$/.test(value) ? value : "direct");
/** An answer of its own: an empty list means the question was not asked or not answered. */
export const NO_TOOLS = "None of these";
const KIND_TOOLS = {
  ecommerce: ["Shopify", "WooCommerce", "Amazon Seller", "TikTok Shop", "Klaviyo", "Meta Ads", "Google Ads", "Gorgias"],
  saas: ["HubSpot", "Salesforce", "Stripe", "Intercom", "PostHog", "Mixpanel", "Google Ads"],
  agency: ["Google Ads", "Meta Ads", "TikTok Ads", "Semrush", "HubSpot", "Asana", "ClickUp"],
  "other-tech": ["HubSpot", "Salesforce", "Stripe", "Zendesk", "Jira", "Datadog"],
  other: ["HubSpot", "Salesforce", "Shopify", "Stripe", "Google Ads", "Zendesk"],
} satisfies Record<typeof APPLICATION_KINDS[number], string[]>;
const ROLE_TOOLS = {
  founder: ["Stripe", "QuickBooks", "HubSpot"],
  marketing: ["Semrush", "Klaviyo", "Meta Ads"],
  sales: ["HubSpot", "Salesforce", "Attio"],
  operations: ["QuickBooks", "NetSuite", "Zendesk"],
  product: ["Linear", "Jira", "Sentry"],
  other: ["QuickBooks", "NetSuite"],
} satisfies Record<typeof APPLICATION_ROLES[number], string[]>;
/** How many tools a role adds to those of the company type. */
const ROLE_EXTRAS = 3;
/** Names the form offered before. Forms already open and connected services still send them, so both APIs accept them. Never offer them. */
const EARLIER_TOOLS = ["Gmail", "Google Calendar", "Outlook", "Google Drive", "Google Sheets", "Notion", "Google Analytics", "GitHub",
  "Search Console", "Mailchimp", "LinkedIn", "Calendly", "Airtable", "Figma"];
const offered = new Set([...Object.values(KIND_TOOLS).flat(), ...Object.values(ROLE_TOOLS).flat(), "other", NO_TOOLS]);
const accepted = new Set([...offered, ...EARLIER_TOOLS]);
/** Files in public/brands/integrations/. By design, Gorgias and NetSuite show their name only. */
export const TOOL_ICONS: Record<string, string> = {
  "Amazon Seller": "amazon.svg", Asana: "asana.svg", Attio: "attio.svg", ClickUp: "clickup.svg", Datadog: "datadog.png", "Google Ads": "google-ads.svg",
  HubSpot: "hubspot.svg", Intercom: "intercom.svg", Jira: "jira.svg", Klaviyo: "klaviyo.svg", Linear: "linear.svg", "Meta Ads": "meta.svg",
  Mixpanel: "mixpanel.png", PostHog: "posthog.svg", QuickBooks: "quickbooks.svg", Salesforce: "salesforce.svg", Semrush: "semrush.svg", Sentry: "sentry.svg",
  Shopify: "shopify.svg", Stripe: "stripe.svg", "TikTok Ads": "tiktok.svg", "TikTok Shop": "tiktok.svg", WooCommerce: "woocommerce.svg", Zendesk: "zendesk.svg",
};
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
  tools: z.array(z.string().refine(value => accepted.has(value))).min(1).max(accepted.size)
    .refine(value => value.length === 1 || !value.includes(NO_TOOLS)), toolsOther: other,
  firstTask: z.string().transform(value => value.replace(/\r\n?/g, "\n"))
    .refine(value => !/\p{Cc}/u.test(value.replaceAll("\n", "")), "Control characters are not allowed")
    .pipe(z.string().trim().min(1).max(1000)),
  targetMarkets: applicationTargetMarkets.optional(),
  locale: z.enum(LOCALES), sourcePage: applicationSourcePage.default("direct"),
}).strict().superRefine(requireOtherText("companyKind", "chatApps", "tools"));

/** The choices in order. Tools chosen under an earlier company type or role stay visible, so nothing hidden is submitted. */
export function applicationTools(kind: typeof APPLICATION_KINDS[number], role: typeof APPLICATION_ROLES[number], selected: string[]) {
  const shown: string[] = KIND_TOOLS[kind];
  const extras = ROLE_TOOLS[role].filter(value => !shown.includes(value)).slice(0, ROLE_EXTRAS);
  return [...new Set([...shown, ...extras, ...selected.filter(value => value !== "other" && value !== NO_TOOLS)]), "other", NO_TOOLS];
}

/** Adds or removes a choice. "None of these" and the other choices clear each other. */
export function toggleChoice(selected: string[], value: string) {
  if (selected.includes(value)) return selected.filter(item => item !== value);
  return value === NO_TOOLS ? [NO_TOOLS] : [...selected.filter(item => item !== NO_TOOLS), value];
}

/** Drops what the form no longer offers from a saved draft. */
export const offeredTools = (selected: string[]) => selected.filter(value => offered.has(value));
