/**
 * Catalog services in the order most teams look for them, for the Popular sort on the Integrations page.
 *
 * The catalog carries no popularity of its own, so this order is kept by hand. It weighs public usage rankings (the most
 * used apps on Zapier, and successful agent calls per service on https://oomol.com/integrations/ranking/) for the teams
 * Waka serves. Keep several services of every category here: a category page shows the same order. An ID the catalog no
 * longer has is skipped.
 */
export const POPULAR_SERVICES: readonly string[] = [
  "gmail", "googlesheets", "slack", "googlecalendar", "googledrive", "notion", "hubspot", "github", "shopify", "outlook",
  "googledocs", "salesforce", "stripe", "google_analytics", "airtable", "linear", "meta", "microsoft_teams", "jira", "mailchimp",
  "googleads", "trello", "asana", "google_search_console", "linkedin", "calendly", "zoom", "figma", "dropbox", "clickup",
  "monday", "instagram", "quickbooks", "one_drive", "typeform", "youtube", "twitter", "excel", "zendesk", "intercom",
  "klaviyo", "woocommerce", "amazon_sp_api", "wordpress", "posthog", "supabase", "tiktok_shop", "whatsapp", "telegram", "discord",
  "canva", "googleforms", "paypal", "tiktok_business", "outlook_calendar", "confluence", "xero", "reddit", "googlemeet", "googleslides",
  "ebay", "etsy", "pipedrive", "attio", "webflow", "googletasks", "microsoft_todo", "todoist", "square", "jotform",
  "box", "twilio", "sendgrid", "apollo", "ahrefs", "semrush", "openai", "gemini", "anthropic", "perplexity",
  "mercado_livre", "shopee", "big_commerce", "aftership", "lazada", "ship_station", "gitlab", "bitbucket", "sentry", "vercel",
  "cloudflare", "aws_s3", "google_bigquery", "mixpanel", "amplitude", "datadog", "activecampaign", "customerio", "brevo", "freshdesk",
  "gorgias", "miro", "coda", "smartsheet", "google_maps", "googlephotos", "googlechat", "pandadoc", "dropbox_sign", "survey_monkey",
  "generic_imap", "zoho_mail", "netsuite", "odoo", "razorpay", "adyen", "wise", "chargebee", "revenuecat", "brex",
  "hunter", "clay", "lemlist", "instantly_ai", "crunchbase", "similarweb_digitalrank_api", "g2", "fireflies", "granola", "otter_ai",
  "elevenlabs", "heygen", "huggingface", "openrouter", "deepl", "cursor", "deepseek", "vimeo", "spotify", "bluesky",
  "adobe_commerce", "17track", "nuvemshop", "vtex", "bling", "omie", "conta_azul", "olist_tiny", "ozon", "walmart_marketplace",
  "printify", "ship_bob", "triple_whale", "helium10", "baselinker", "feishu", "lark", "dingtalk_mcp", "wecom_mcp", "jushuitan",
  "lingxing", "sellersprite_mcp", "line", "databricks", "mongo_db_atlas_administration", "elasticsearch", "grafana", "segment", "hotjar", "microsoft_clarity",
  "bamboohr", "greenhouse", "lever", "rippling", "one_password", "okta", "auth0_management", "bitwarden", "snyk", "virustotal",
  "cloudinary", "unsplash", "freepik", "photoroom", "mapbox", "yelp", "tripadvisor", "foursquare", "braze", "kit",
  "beehiiv", "resend", "loops", "ghost", "typefully", "postiz", "sanity", "contentful", "netlify", "pagerduty",
];

const RANKS = new Map(POPULAR_SERVICES.map((service, index) => [service, index]));

/** Sort by popularity, then by name for services not in the list. */
export function byPopularity(left: { service: string; displayName: string }, right: { service: string; displayName: string }): number {
  return (
    (RANKS.get(left.service) ?? POPULAR_SERVICES.length) - (RANKS.get(right.service) ?? POPULAR_SERVICES.length) ||
    left.displayName.localeCompare(right.displayName)
  );
}
