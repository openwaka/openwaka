/** Social and ad platforms with a dedicated sign-in, shared by the agent's routing and the Integrations page. */

const social = new Map(Object.entries({
  x: "twitter", twitter: "twitter", instagram: "instagram", facebook: "facebook", threads: "threads",
  linkedin: "linkedin", linkedin_community: "linkedin", tiktok: "tiktok", youtube: "youtube", pinterest: "pinterest",
  google_business_profile: "googlebusiness", googlebusiness: "googlebusiness", google_my_business: "googlebusiness",
}));
const ads = new Map(Object.entries({
  meta: "meta", facebook: "meta", instagram: "instagram", google: "google", tiktok: "tiktok",
  microsoft: "microsoft", linkedin: "linkedin", pinterest: "pinterest", reddit: "reddit",
}));
/** Names that mean the ad platform without an `_ads` suffix, mostly service IDs of the app catalog. */
const adServices = new Map(Object.entries({
  meta: "meta", microsoft: "microsoft", googleads: "google", tiktok_business: "tiktok", tiktok_business_mcp: "tiktok",
}));

export function preferredPlatform(value: string, requested?: "social" | "ads" | "oomol") {
  const slug = value.toLowerCase().replace(/[ -]+/g, "_");
  const ad = ads.get(slug.replace(/_ads$/, ""));
  const service = adServices.get(slug) ?? (requested === "ads" || slug.endsWith("_ads") ? ad : undefined);
  if (service) return { source: "ads", platform: service };
  const account = social.get(slug);
  if (account) return { source: "social", platform: account };
  return { source: "oomol", platform: slug };
}

export type ServiceSource = "social" | "ads";

/**
 * One card per platform. `id` is its address under /connector, the app catalog's ID where it has one. `social` and `ads`
 * are the platform names AIsa signs in with.
 */
export type IntegrationPlatform = { id: string; name: string; icon: string } & Partial<Record<ServiceSource, string>>;

const icon = (file: string) => `/brands/integrations/${file}.svg`;
export const PLATFORMS: readonly IntegrationPlatform[] = [
  { id: "instagram", name: "Instagram", icon: icon("instagram"), social: "instagram" },
  { id: "meta", name: "Facebook / Meta", icon: icon("meta"), social: "facebook", ads: "meta" },
  { id: "googleads", name: "Google Ads", icon: icon("google-ads"), ads: "google" },
  { id: "tiktok", name: "TikTok", icon: icon("tiktok"), social: "tiktok", ads: "tiktok" },
  { id: "linkedin", name: "LinkedIn", icon: icon("linkedin"), social: "linkedin", ads: "linkedin" },
  { id: "twitter", name: "X / Twitter", icon: icon("x"), social: "twitter" },
  { id: "youtube", name: "YouTube", icon: icon("youtube"), social: "youtube" },
  { id: "pinterest", name: "Pinterest", icon: icon("pinterest"), social: "pinterest", ads: "pinterest" },
  { id: "threads", name: "Threads", icon: icon("threads"), social: "threads" },
  { id: "google_business_profile", name: "Google Business Profile", icon: icon("google-business-profile"), social: "googlebusiness" },
  { id: "microsoft_ads", name: "Microsoft Ads", icon: icon("microsoft-ads"), ads: "microsoft" },
  { id: "reddit_ads", name: "Reddit Ads", icon: icon("reddit"), ads: "reddit" },
];

/** The platform an app service or a social or ad account belongs to, or null when it keeps a card of its own. */
export function platformOf(name: string, source?: ServiceSource): IntegrationPlatform | null {
  const route = preferredPlatform(name, source);
  if (route.source === "oomol") return null;
  // An ad sign-in with Instagram makes a Meta connection.
  const platform = route.source === "ads" && route.platform === "instagram" ? "meta" : route.platform;
  return PLATFORMS.find((item) => item[route.source as ServiceSource] === platform) ?? null;
}

/** Where a new sign-in goes first: the platform's own account, then its ad account. */
export function platformSources(platform: IntegrationPlatform): ServiceSource[] {
  return (["social", "ads"] as const).filter((source) => platform[source]);
}
