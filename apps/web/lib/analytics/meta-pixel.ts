const META_PIXEL_ID_PATTERN = /^\d{5,20}$/;

/** Sensitive token-bearing or private document routes that must never be sent to Meta Pixel. */
const META_PIXEL_EXCLUDED_PATH = /^\/(?:invite|join|connect|p|connector\/callback)(?:\/|$)/i;

/** Redirect targets carrying invitation, join, connect, document, or OAuth callback routes in query strings. */
const META_PIXEL_EXCLUDED_QUERY = /(?:^|[?&])next=(?:%2F|\/)(?:connect|invite|join|p|connector(?:%2F|\/)callback)(?:%2F|\/|%3F|\?|&|$)/i;

/**
 * Validate NEXT_PUBLIC_META_PIXEL_ID. Meta Pixel IDs are numeric strings; blank or non-numeric values keep the pixel
 * off and prevent script injection when interpolated into the `<head>` snippet.
 */
export function metaPixelId(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && META_PIXEL_ID_PATTERN.test(trimmed) ? trimmed : null;
}

/** Short-lived one-shot cookie set on public sign-up responses so the browser fires CompleteRegistration once. */
export const META_PIXEL_REGISTRATION_COOKIE = "waka_meta_reg";

/** Return true when the path or query carries a private link, token, or OAuth callback. */
export function isMetaPixelExcludedUrl(pathname: string, search = ""): boolean {
  const cleanPath = pathname.split(/[?#]/)[0] || "/";
  return META_PIXEL_EXCLUDED_PATH.test(cleanPath) || META_PIXEL_EXCLUDED_QUERY.test(search);
}

/**
 * Return true when an auth request's Referer points to a public sign-up surface rather than an excluded/private route.
 * OAuth callbacks arriving from external providers omit or carry the provider's Referer and are validated again client-side
 * on the landing destination.
 */
export function isPublicMetaPixelRegistration(headers: Headers | null | undefined): boolean {
  const referer = headers?.get("referer");
  if (!referer) return true;
  try {
    const url = new URL(referer);
    return !isMetaPixelExcludedUrl(url.pathname, url.search);
  } catch {
    return false;
  }
}

/** Check whether the one-shot Meta Pixel registration flag cookie is present in document.cookie. */
export function hasMetaPixelRegistrationCookie(cookieHeader: string): boolean {
  return /(?:^|;\s*)waka_meta_reg=1(?:;|$)/.test(cookieHeader);
}

/**
 * Official Meta Pixel base snippet, wrapped in a runtime check so token-bearing routes never load fbevents.js or send
 * their URL to Meta.
 */
export function metaPixelInitScript(pixelId: string): string {
  const validated = metaPixelId(pixelId);
  if (!validated) throw new Error("Invalid Meta Pixel ID");
  return [
    `if(!${META_PIXEL_EXCLUDED_PATH.toString()}.test(location.pathname)&&!${META_PIXEL_EXCLUDED_QUERY.toString()}.test(location.search)){`,
    `!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');`,
    `fbq('init','${validated}');`,
    `fbq('track','PageView');`,
    `}`,
  ].join("");
}

/** Fallback `<noscript>` beacon URL for the Meta Pixel base code. */
export function metaPixelNoScriptUrl(pixelId: string): string {
  const validated = metaPixelId(pixelId);
  if (!validated) throw new Error("Invalid Meta Pixel ID");
  return `https://www.facebook.com/tr?id=${validated}&ev=PageView&noscript=1`;
}
