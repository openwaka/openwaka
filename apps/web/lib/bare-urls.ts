import { parse, postprocess, preprocess } from "micromark";
import { gfm } from "micromark-extension-gfm";

/** Punctuation of Chinese, Japanese and Korean text. Never part of an address, unlike their letters, as in /wiki/北京 and /wiki/佐々木. */
const WIDE = "\\u2018-\\u201d\\u2026\\u3000-\\u3003\\u3008-\\u3020\\u3030\\uff01-\\uff0f\\uff1a-\\uff20\\uff3b-\\uff40\\uff5b-\\uff65";
const WIDE_PUNCTUATION = new RegExp(`[${WIDE}]`);
const NEXT_ADDRESS = new RegExp(`^[${WIDE}]+(?=https?://)`, "i");
// Consume each possible address once, including any other URLs in its query string.
function hasCandidate(source: string) {
  for (const [address] of source.matchAll(/https?:\/\/[^\s<]*/gi)) {
    if (WIDE_PUNCTUATION.test(address)) return true;
  }
  return false;
}

/** The address without the ASCII punctuation that GitHub's rules also leave out at its end. */
function trimmed(address: string): string {
  let extra = 0;
  for (const char of address) {
    if (char === ")") extra++;
    if (char === "(") extra--;
  }
  let end = address.length;
  while (end > 0) {
    const char = address[end - 1]!;
    if (char === ")" && extra > 0) extra--;
    else if (!/[?!.,:;*_~'"]/.test(char)) break;
    end--;
  }
  return address.slice(0, end);
}

/**
 * Markdown in which a bare address ends before wide punctuation. GitHub's rules end one only at a space or "<", so in
 * "（https://openwaka.com/p/1）。下一步" they would link the rest of the sentence too. Such an address becomes <address>, and what
 * follows it is Markdown again. Links with their own text and code stay as they are. Web chat's renderer has this rule itself.
 */
export function endBareUrls(markdown: string): string {
  let source = markdown;
  // Another pass, because the text that the first address had swallowed can hold a second one. Each pass reads all of the text again,
  // so a long one gets fewer.
  for (let pass = 0; pass < 20 && (!pass || pass * source.length < 500_000) && hasCandidate(source); pass += 1) {
    let next = "", from = 0;
    for (const [kind, token] of postprocess(parse({ extensions: [gfm()] }).document().write(preprocess()(source, undefined, true)))) {
      if (kind !== "enter" || (token.type as string) !== "literalAutolinkHttp") continue;
      // Addresses in a row, such as "https://a.example、https://b.example。", need no pass of their own.
      for (let start = token.start.offset, end; (end = source.slice(start, token.end.offset).search(WIDE_PUNCTUATION)) >= 0;) {
        const url = trimmed(source.slice(start, start + end));
        next += `${source.slice(from, start)}<${url}>`;
        from = start + url.length;
        const gap = NEXT_ADDRESS.exec(source.slice(from, token.end.offset));
        if (!gap) break;
        start = from + gap[0].length;
      }
    }
    if (!from) break;
    source = next + source.slice(from);
  }
  return source;
}
