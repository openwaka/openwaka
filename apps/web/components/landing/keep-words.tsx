import type { ReactNode } from "react";

/**
 * Chinese has no spaces, so a browser may end a line between any two characters and a heading can break inside a word
 * ("问" at the end of one line, "题" at the start of the next). These helpers find the words in a heading and keep each on
 * one line. Lines still break between words.
 *
 * The words come from the runtime's own dictionary (Intl.Segmenter), plus:
 * - the words in EXTRA, which that dictionary splits, and the few in FIRST, which it cuts through;
 * - a lone character in BINDS_BACK or ENDS_A_WORD with the word before it ("聊到的", "三个", "开会前", "供应商");
 * - a lone character in LEANS_FORWARD with the word after it, so that a line does not end on "和" or "把" ("和竞品"),
 *   when that is a whole word: one of several characters, or a lone one in LEANS_FORWARD or WHOLE;
 * - the heading's last character with the word before it, so that it does not get a line to itself.
 *
 * Every rule only joins characters, and only characters it names. A lone character in no list may be a word of its own
 * ("发") or a piece of a word the dictionary cut up ("资" of "资质"), so nothing joins it and a line breaks beside it as it
 * did before. Joining it to the next word by default once turned "供应商发邮件" into "供应" and "商发邮件", which left
 * the line only the break inside the word.
 */

/**
 * Words in the site's headings that the dictionary splits into pieces. One counts only where it starts and ends on the
 * dictionary's own cuts, so it joins whole pieces and never cuts a word the dictionary knows: "点开" is not taken out of
 * "10 点开始". Longer entries win.
 */
const EXTRA = [
  ...["调研", "竞品", "截图", "达人", "复用", "买家", "下单", "文档", "编程", "手动", "选品", "广告库", "拼表", "有没有"],
  ...["教一次", "下架", "上新", "客服", "营销", "密钥", "私聊", "群聊", "内置", "接入", "链接", "汇总", "测评", "测算", "结转", "绑定"],
  ...["改动", "开源", "源码", "自定义", "排查", "归类", "试试", "说说", "查查", "拓客", "获客", "单点", "带上", "全队", "上月", "试点"],
  ...["社群", "主理人", "品类", "类目", "建联", "短名单", "下一批", "下一个", "下一次", "横向", "调用", "去重", "拆清", "说清", "抄进"],
  ...["资质", "偏薄", "官网", "首轮", "归并", "父子体", "跑完", "一句话", "赛道", "做站", "写明", "报出", "问遍", "体检", "社媒"],
  ...["星级", "待改", "拉取", "归进", "点开", "涨粉", "弄清楚", "越来越多", "长什么样", "如实", "标注", "宁缺毋滥", "多邻国", "坎皮纳斯", "用上", "原话", "创意会"],
  ...["供应商", "机器人", "早间", "收件箱", "商机", "额度", "会后", "子处理方", "跨境", "第三方", "权属", "合规", "免责", "在线", "代答", "在岗", "订阅源"],
].sort((a, b) => b.length - a.length);

/**
 * Words the dictionary cuts through instead ("关键" and "词调" for "关键词调研"), taken out before it reads the rest. Each
 * must be a word wherever its characters appear together.
 */
const FIRST = /(关键词|每周一|体检|指令)/u;

/** A lone character that belongs to the word before it, whatever that is: a particle ("的"), or a measure word ("个"). */
const BINDS_BACK = new Set([..."的了吗呢吧们着过个条份件款家步次张种位封篇项笔页"]);

/**
 * A lone character that ends the word before it: a word of place or time ("里", "前"), a verb's result ("好"), or a noun
 * ending the dictionary cuts off ("商", "化", "员"). After a character that leans forward it starts the next phrase
 * instead ("比" and "前一周"), so there it joins nothing. Where one starts a word the dictionary does not know ("额度"),
 * list that word in EXTRA.
 */
const ENDS_A_WORD = new Set([..."里前后内外中时名样库表组事好商人化者员量率额数费版号值品货包卡区词"]);

/**
 * A lone character that reads with the word after it: a conjunction, a preposition, an adverb, a modal verb or a
 * determiner. Several in a row stay together ("会先", "也都").
 */
const LEANS_FORWARD = new Set([..."和与或及把被在从到按向对比为给让请由靠凭经跟像是再先就也都还才刚该快会能要可已并只不很最更真每这那哪第各某另同本近无全新小用"]);

/** A lone character that is always a word of its own, so the character before it can lean on it ("请你", "按月"). */
const WHOLE = new Set([..."你我它他她谁年月周日天有"]);

/** The longest piece kept on one line. A longer one is a run the rules could not read, and it must still fit a phone. */
const LONGEST = 6;

const HAN = /\p{Script=Han}/u;
const size = (text: string) => [...text].length;

type Word = { text: string; chinese: boolean };

/** The dictionary's words in `text`, where a run of them that spells a word in EXTRA is one word. */
function dictionaryWords(segmenter: Intl.Segmenter, text: string): Word[] {
  const segments = [...segmenter.segment(text)];
  const cuts = new Set(segments.map(({ index }) => index)).add(text.length);
  const words: Word[] = [];
  for (let at = 0; at < segments.length; at += 1) {
    const { segment, index, isWordLike } = segments[at];
    const extra = EXTRA.find((word) => text.startsWith(word, index) && cuts.has(index + word.length));
    if (!extra) {
      words.push({ text: segment, chinese: Boolean(isWordLike) && HAN.test(segment) });
      continue;
    }
    while (at + 1 < segments.length && segments[at + 1].index < index + extra.length) at += 1;
    words.push({ text: extra, chinese: true });
  }
  return words;
}

/**
 * `text` cut into pieces, each of which stays on one line; joined, the pieces are `text` again. Text without Chinese
 * characters is one piece: a browser already breaks it between words.
 */
export function keepTogether(text: string): string[] {
  if (!HAN.test(text) || typeof Intl.Segmenter !== "function") return [text];
  const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
  // The words of FIRST, of EXTRA and of the dictionary, each with the lone characters that belong to its end.
  const words: Word[] = [];
  const add = ({ text: part, chinese }: Word) => {
    const before = words.at(-1);
    const ends = BINDS_BACK.has(part) || (ENDS_A_WORD.has(part) && !LEANS_FORWARD.has(before?.text ?? ""));
    if (chinese && before?.chinese && ends) before.text += part;
    else words.push({ text: part, chinese });
  };
  for (const [index, part] of text.split(FIRST).entries()) {
    if (index % 2) add({ text: part, chinese: true });
    else dictionaryWords(segmenter, part).forEach(add);
  }
  // A character that leans forward takes the word after it, unless that is a lone character no list names.
  const pieces: string[] = [];
  let leaning = false;
  for (const { text: word, chinese } of words) {
    const lone = size(word) === 1;
    const forward = chinese && lone && LEANS_FORWARD.has(word);
    if (leaning && chinese && (!lone || forward || WHOLE.has(word))) pieces[pieces.length - 1] += word;
    else pieces.push(word);
    leaning = forward;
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
