import type { ReactNode } from "react";

/**
 * Chinese has no spaces, so a browser may end a line between any two characters and a heading can break inside a word
 * ("问" at the end of one line, "题" at the start of the next). These helpers find the words in a heading and keep each on
 * one line. Lines still break between words. Every rule only joins characters, so where a rule is wrong or knows nothing,
 * a heading breaks as it did before.
 *
 * The words come from the runtime's own dictionary (Intl.Segmenter), plus:
 * - the words in EXTRA, which that dictionary splits;
 * - a lone character after a word, when it is a particle or a word of place that belongs to that word ("聊到的", "开会前");
 * - any other lone character with the word after it, so that a line does not end on "和" or "把" and a word the
 *   dictionary does not know stays whole ("教一次", "和竞品", "下架");
 * - the heading's last character with the word before it, so that it does not get a line to itself.
 */

/** Words in the site's headings that the dictionary splits or joins wrongly. Longer entries win. */
const EXTRA = ["关键词", "调研", "竞品", "截图", "达人", "复用", "买家", "下单", "文档", "编程", "手动", "选品", "广告库", "拼表", "每周一", "有没有"];
const EXTRA_PATTERN = new RegExp(`(${[...EXTRA].sort((a, b) => b.length - a.length).join("|")})`, "u");

/** A lone character that belongs to the word before it: a particle, a word of place or time, a one-character noun ending. */
const BINDS_BACK = new Set([..."的了吗呢吧们着里前后内外中时名样库表页组"]);

/** The longest piece kept on one line. A longer one is a run the rules could not read, and it must still fit a phone. */
const LONGEST = 6;

const HAN = /\p{Script=Han}/u;
const size = (text: string) => [...text].length;

/**
 * `text` cut into pieces, each of which stays on one line; joined, the pieces are `text` again. Text without Chinese
 * characters is one piece: a browser already breaks it between words.
 */
export function keepTogether(text: string): string[] {
  if (!HAN.test(text) || typeof Intl.Segmenter !== "function") return [text];
  const words = new Intl.Segmenter("zh", { granularity: "word" });
  const pieces: string[] = [];
  /** Whether the last piece is a Chinese word, and whether it still ends in a lone character that takes the next word. */
  let chinese = false;
  let leaning = false;
  const add = (part: string, word: boolean) => {
    const lone = word && size(part) === 1;
    if (word && chinese && (leaning || (lone && BINDS_BACK.has(part)))) pieces[pieces.length - 1] += part;
    else pieces.push(part);
    chinese = word;
    leaning = lone && !BINDS_BACK.has(part);
  };
  for (const [index, part] of text.split(EXTRA_PATTERN).entries()) {
    if (index % 2) add(part, true);
    else for (const { segment, isWordLike } of words.segment(part)) add(segment, Boolean(isWordLike) && HAN.test(segment));
  }
  const last = pieces.findLastIndex((piece) => HAN.test(piece));
  if (last > 0 && size(pieces[last]) === 1 && HAN.test(pieces[last - 1])) pieces.splice(last - 1, 2, pieces[last - 1] + pieces[last]);
  return pieces;
}

/** A heading's text for JSX, with each Chinese word kept on one line. Other languages' text comes back unchanged. */
export function keepWords(text: string): ReactNode {
  const pieces = keepTogether(text);
  if (pieces.length === 1) return text;
  return pieces.map((piece, index) => (HAN.test(piece) && size(piece) > 1 && size(piece) <= LONGEST ? <span key={index} className="whitespace-nowrap">{piece}</span> : piece));
}
