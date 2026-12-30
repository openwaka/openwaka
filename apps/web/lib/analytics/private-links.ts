/** Sensitive token-bearing or private document routes. */
export const PRIVATE_LINK_PATH = /^\/(?:welcome|checkout|invite|join|connect(?:-api)?|comment-reply|p|teams\/upload|api\/teams\/files|connector\/callback)(?:\/|$)/i;

/** Redirect targets carrying invitation, join, connect, document, or OAuth callback routes in query strings. */
export const PRIVATE_LINK_NEXT = /(?:^|[?&])next=(?:%2F|\/)(?:welcome|checkout|connect(?:-api)?|comment-reply|invite|join|p|teams(?:%2F|\/)upload|api(?:%2F|\/)teams(?:%2F|\/)files|connector(?:%2F|\/)callback)(?:%2F|\/|%3F|\?|&|$)/i;

/**
 * Return true when an auth request's Referer points to a public sign-up surface rather than a private link. Meta Pixel
 * and Dub leave out sign-ups that start from an invitation. OAuth callbacks arriving from external providers omit or carry
 * the provider's Referer.
 */
export function isPublicRegistration(headers: Headers | null | undefined): boolean {
  const referer = headers?.get("referer");
  return !referer || isPublicDestination(referer);
}

export function isPublicDestination(destination: string, base?: string): boolean {
  try {
    const url = new URL(destination, base);
    return !PRIVATE_LINK_PATH.test(url.pathname) && !PRIVATE_LINK_NEXT.test(url.search);
  } catch {
    return false;
  }
}
