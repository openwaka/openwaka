/** Names that capitalizing the words of a service's id gets wrong. */
const NAMES: Record<string, string> = {
  activecampaign: "ActiveCampaign", aftership: "AfterShip", big_commerce: "BigCommerce", clickup: "ClickUp", github: "GitHub", gitlab: "GitLab",
  googleads: "Google Ads", googlecalendar: "Google Calendar", googlechat: "Google Chat", googledocs: "Google Docs", googledrive: "Google Drive",
  googleforms: "Google Forms", googlemeet: "Google Meet", googlephotos: "Google Photos", googlesheets: "Google Sheets", googleslides: "Google Slides",
  googletasks: "Google Tasks", google_bigquery: "Google BigQuery", hubspot: "HubSpot", linkedin: "LinkedIn", one_drive: "OneDrive", openai: "OpenAI",
  paypal: "PayPal", posthog: "PostHog", quickbooks: "QuickBooks", sendgrid: "SendGrid", tiktok_business: "TikTok Business", tiktok_shop: "TikTok Shop",
  whatsapp: "WhatsApp", woocommerce: "WooCommerce", wordpress: "WordPress", youtube: "YouTube",
};

/** A service's name for places that only have its id, such as the text of a card. */
export const serviceName = (service: string): string => NAMES[service]
  ?? service.split(/[_-]+/).filter(Boolean).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");

/**
 * The account's label ends with its service, with or without a number, as in "Team PostHog" or "Team PostHog 2". The name elsewhere
 * does not count, because it can be an ordinary word or another service: "Monday reports", "Notion to Slack". Nor does a part of a word.
 */
export function namesService(label: string, service: string): boolean {
  const name = serviceName(service).replaceAll(" ", "[\\s_-]*");
  return new RegExp(`(?<![\\p{L}\\p{N}])${name}(?:\\s*\\d+)?\\s*$`, "iu").test(label);
}
