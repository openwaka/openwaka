/** Sensitive token-bearing or private document routes. */
export const PRIVATE_LINK_PATH = /^\/(?:invite|join|connect|p|connector\/callback)(?:\/|$)/i;

/** Redirect targets carrying invitation, join, connect, document, or OAuth callback routes in query strings. */
export const PRIVATE_LINK_NEXT = /(?:^|[?&])next=(?:%2F|\/)(?:connect|invite|join|p|connector(?:%2F|\/)callback)(?:%2F|\/|%3F|\?|&|$)/i;

/**
 * Return true when an auth request's Referer points to a public sign-up surface rather than a private link. Meta Pixel
 * and Dub leave out sign-ups that start from an invitation. OAuth callbacks arriving from external providers omit or carry
 * the provider's Referer.
 */
export function isPublicRegistration(headers: Headers | null | undefined): boolean {
  const referer = headers?.get("referer");
  if (!referer) return true;
  try {
    const url = new URL(referer);
    return !PRIVATE_LINK_PATH.test(url.pathname) && !PRIVATE_LINK_NEXT.test(url.search);
  } catch {
    return false;
  }
}
