/**
 * How many characters an address may carry behind its path before the page asks. Campaign tags and the ID of an ad click stay
 * below it together. More is text of its own, which could be something from the conversation that a page or an email told
 * Waka to send along.
 */
export const MAX_CARRIED = 200;

/** Names in a sentence that only look like a host: a file, or a library such as Node.js. */
const NO_HOST = /\.(?:[cm]?[jt]sx?|py|rb|md|txt|json|ya?ml|html?|css|csv|tsv|xlsx?|docx?|pptx?|pdf|zip|png|jpe?g|gif|webp|svg|mp[34]|sh|sql)$/i;
/** A host with the rest of its address, in which a file or another address names no site of its own. */
const HOST = /(https?:\/\/)?((?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?:xn--[a-z\d-]+|\p{L}{2,}))(?![\p{L}\p{N}-]|\.\p{L})(?:[/?#]\S*)?/giu;

/** As the browser writes a host, so that letters which only look alike do not match. */
const hostOf = (name: string) => URL.parse(`https://${name}`)?.hostname.replace(/^www\./, "") ?? null;
const sameSite = (one: string, other: string) => one === other || one.endsWith(`.${other}`) || other.endsWith(`.${one}`);

export type LinkDoubt =
  /** The words name one site and the link opens another. */
  | { reason: "elsewhere"; named: string; host: string }
  /** The address carries a long text to that site. */
  | { reason: "carries"; host: string };

/** Why the page asks before it opens a link in a reply. Null opens at once, which is most of them. */
export function linkDoubt(href: string, words: string): LinkDoubt | null {
  const url = URL.parse(href);
  if (!url) return null;
  const host = hostOf(url.host.replace(/:\d+$/, "")) ?? url.hostname;
  for (const [, scheme, name] of words.matchAll(HOST)) {
    if (!scheme && NO_HOST.test(name!)) continue;
    const named = hostOf(name!);
    if (named && !sameSite(named, host)) return { reason: "elsewhere", named: name!, host };
  }
  return url.search.length + url.hash.length > MAX_CARRIED ? { reason: "carries", host } : null;
}
