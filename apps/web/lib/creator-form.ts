/** Only the public response link belongs here. Never expose a Base or its review view. */
export function creatorFormUrl(value = "https://aisateam.jp.larksuite.com/share/base/shrjprmI4FapfTVFahOYeExqThe") {
  if (!value || !URL.canParse(value)) return;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.port) return;
  if (!url.hostname.endsWith(".larksuite.com") || !/^\/share\/base\/shr[A-Za-z0-9]+\/?$/.test(url.pathname)) return;
  return url.href;
}

export const submissionUrl = creatorFormUrl(process.env.WAKA_CREATOR_FORM_URL);
