import { parse, postprocess, preprocess } from "micromark";
import { gfm } from "micromark-extension-gfm";

/** Punctuation of Chinese, Japanese and Korean text. Never part of an address, unlike their letters: /wiki/北京 is one. */
const WIDE = "\\u2018-\\u201d\\u2026\\u3000-\\u303f\\uff01-\\uff0f\\uff1a-\\uff20\\uff3b-\\uff40\\uff5b-\\uff65";
const WIDE_PUNCTUATION = new RegExp(`[${WIDE}]`);
const CANDIDATE = new RegExp(`https?://[^\\s<]*[${WIDE}]`, "i");

/** The address without the ASCII punctuation that GitHub's rules also leave out at its end. */
function trimmed(address: string): string {
  for (let url = address; ; url = url.slice(0, -1)) {
    if (/[?!.,:;*_~'"]$/.test(url)) continue;
    if (!url.endsWith(")") || url.split(")").length <= url.split("(").length) return url;
  }
}

/**
 * Markdown in which a bare address ends before wide punctuation. GitHub's rules end one only at a space or "<", so in
 * "（https://openwaka.com/p/1）。下一步" they would link the rest of the sentence too. Such an address becomes <address>, and what
 * follows it is Markdown again. Links with their own text and code stay as they are. Web chat's renderer has this rule itself.
 */
export function endBareUrls(markdown: string): string {
  let source = markdown;
  // Another pass, because the text that the first address had swallowed can hold a second one. The limit bounds the work on hostile text.
  for (let pass = 0; pass < 20 && CANDIDATE.test(source); pass += 1) {
    let next = "", from = 0;
    for (const [kind, token] of postprocess(parse({ extensions: [gfm()] }).document().write(preprocess()(source, undefined, true)))) {
      if (kind !== "enter" || (token.type as string) !== "literalAutolinkHttp") continue;
      const address = source.slice(token.start.offset, token.end.offset), end = address.search(WIDE_PUNCTUATION);
      if (end < 0) continue;
      const url = trimmed(address.slice(0, end));
      next += `${source.slice(from, token.start.offset)}<${url}>`;
      from = token.start.offset + url.length;
    }
    if (!from) break;
    source = next + source.slice(from);
  }
  return source;
}
