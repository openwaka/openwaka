/** An explicit blank or invalid override disables hosted applications and hides the partner page. */
export function dubApplication(value = "https://partners.dub.co/openwaka/channel") {
  if (!value || !URL.canParse(value)) return;
  const url = new URL(value);
  if (url.protocol === "https:" && url.origin === "https://partners.dub.co" && url.pathname !== "/" && !url.username && !url.password) {
    return url.href;
  }
}

export const applicationUrl = dubApplication(process.env.WAKA_PARTNER_APPLICATION_URL);
export const showPartnerProgram = !!applicationUrl;

/** Referral attribution needs the hosted program and a server-only Dub API key. Read at build time by the public layouts. */
export function dubAttributionEnabled() {
  return Boolean(applicationUrl && process.env.DUB_API_KEY?.trim());
}
