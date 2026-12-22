/** Channel accounts without an inbox use reserved domains (RFC 2606). */
const WHATSAPP_EMAIL_DOMAIN = "whatsapp.invalid";
export const SLACK_EMAIL_DOMAIN = "slack.invalid";
export const TEAMS_EMAIL_DOMAIN = "teams.invalid";
export const PLACEHOLDER_EMAIL_DOMAINS = [WHATSAPP_EMAIL_DOMAIN, SLACK_EMAIL_DOMAIN, TEAMS_EMAIL_DOMAIN] as const;

function hasDomain(email: string | null | undefined, domain: string): boolean {
  return typeof email === "string" && email.toLowerCase().endsWith("@" + domain);
}

export function isWhatsappPlaceholderEmail(email: string | null | undefined): boolean {
  return hasDomain(email, WHATSAPP_EMAIL_DOMAIN);
}

export function isSlackPlaceholderEmail(email: string | null | undefined): boolean {
  return hasDomain(email, SLACK_EMAIL_DOMAIN);
}

export function isTeamsPlaceholderEmail(email: string | null | undefined): boolean {
  return hasDomain(email, TEAMS_EMAIL_DOMAIN);
}

export function isTeamPlaceholderEmail(email: string | null | undefined): boolean {
  return isSlackPlaceholderEmail(email) || isTeamsPlaceholderEmail(email);
}

export function isPlaceholderEmail(email: string | null | undefined): boolean {
  return PLACEHOLDER_EMAIL_DOMAINS.some(domain => hasDomain(email, domain));
}

/** Lets scheduled Slack delivery check the workspace without storing a second identity. */
export function slackPlaceholderPrefix(slackTeamId: string): string {
  return `slack-${slackTeamId.toLowerCase()}-`;
}

export function canLinkChat(user: { email: string; emailVerified: boolean }): boolean {
  return user.emailVerified || isPlaceholderEmail(user.email);
}
