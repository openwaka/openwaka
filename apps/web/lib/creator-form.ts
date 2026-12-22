/** The deployment supplies the entire public form URL. Never read a target from the request. */
export function creatorFormUrl(value: string | undefined) {
  if (!value || !URL.canParse(value)) return;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash) return;
  if (!url.hostname.includes(".") || !/^\/share\/base\/(?:form\/)?shr[A-Za-z0-9]+\/?$/.test(url.pathname)) return;
  return url.href;
}

export const submissionUrl = creatorFormUrl(process.env.WAKA_CREATOR_FORM_URL);
