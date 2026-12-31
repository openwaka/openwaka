import { TextView, type TextViewBlock, type TextViewDocument, type TextViewInline } from "nsh/base";

import { serverUrl } from "./session";

/** What a copied message puts on the clipboard: words that read well anywhere, and the same with its looks for mail and documents. */
export type Copied = { text: string; html?: string };

const escaped = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Where a link leads outside the app, for Setall names its own docs by their path. Null for what is no address there. */
const address = (url: string) => /^(?:https?:|mailto:|tel:)/i.test(url) ? url : url.startsWith("/") ? serverUrl(url) : null;

const inlineText = (content: TextViewInline[] = []): string => content.map((part) => {
  switch (part.type) {
    case "text": case "keyboard": return part.text;
    case "code": return part.code;
    case "math": return part.tex;
    case "break": return "\n";
    case "image": return part.alt || part.src;
    case "footnoteReference": return `[${part.index}]`;
    // The address goes along, or the words alone would lead nowhere.
    case "link": {
      const [words, url] = [inlineText(part.content), address(part.url)];
      return !url || !words || [words, `mailto:${words}`, `tel:${words}`].includes(part.url) ? words || url || "" : `${words} (${url})`;
    }
    case "custom": return part.content ? inlineText(part.content) : part.text ?? "";
    default: return inlineText(part.content);
  }
}).join("");

const MARKS: Partial<Record<TextViewInline["type"], string>> = { strong: "strong", emphasis: "em", strikethrough: "s", underline: "u", superscript: "sup", subscript: "sub", small: "small", highlight: "mark" };
const inlineHtml = (content: TextViewInline[] = []): string => content.map((part) => {
  switch (part.type) {
    case "break": return "<br>";
    case "code": return `<code>${escaped(part.code)}</code>`;
    case "link": { const url = address(part.url); return url ? `<a href="${escaped(url)}">${inlineHtml(part.content)}</a>` : inlineHtml(part.content); }
    case "strong": case "emphasis": case "strikethrough": case "underline": case "superscript": case "subscript": case "small": case "highlight": return `<${MARKS[part.type]}>${inlineHtml(part.content)}</${MARKS[part.type]}>`;
    case "textStyle": return inlineHtml(part.content);
    case "custom": return part.content ? inlineHtml(part.content) : escaped(part.text ?? "");
    default: return escaped(inlineText([part])).replace(/\n/g, "<br>");
  }
}).join("");

const indented = (text: string, by: string) => text.replace(/\n(?=.)/g, `\n${by}`);
const marker = (block: TextViewBlock & { type: "list" }, index: number) => block.ordered ? `${(block.start ?? 1) + index}. ` : "- ";

const blockText = (block: TextViewBlock): string => {
  switch (block.type) {
    case "paragraph": case "heading": return inlineText(block.content);
    case "blockquote": return blocksText(block.children);
    case "list": return block.items.map(({ checked, children }, index) => {
      const mark = marker(block, index);
      const box = checked === undefined ? "" : checked ? "[x] " : "[ ] ";
      return mark + box + indented(blocksText(children, block.loose ? "\n\n" : "\n"), " ".repeat(mark.length));
    }).join(block.loose ? "\n\n" : "\n");
    case "codeBlock": return block.code;
    case "math": return block.tex;
    // A line break within a cell would begin another row.
    case "table": return [...block.head.length ? [block.head] : [], ...block.rows ?? []].map((row) => row.map((cell) => inlineText(cell.content).replace(/\s*\n\s*/g, " ")).join("\t")).join("\n");
    case "rule": return "";
    case "details": return [inlineText(block.summary), blocksText(block.children)].filter(Boolean).join("\n\n");
    case "custom": return block.children ? blocksText(block.children) : block.content ? inlineText(block.content) : block.text ?? "";
  }
};
const blocksText = (blocks: TextViewBlock[], between = "\n\n") => blocks.map(blockText).filter(Boolean).join(between);

/** A table without lines would come out as words in no order. */
const CELL = "border:1px solid #d6d6d6;padding:4px 8px;text-align:";
const blockHtml = (block: TextViewBlock): string => {
  switch (block.type) {
    case "paragraph": return `<p>${inlineHtml(block.content)}</p>`;
    case "heading": return `<h${block.level}>${inlineHtml(block.content)}</h${block.level}>`;
    case "blockquote": return `<blockquote>${blocksHtml(block.children)}</blockquote>`;
    case "list": {
      const tag = block.ordered ? "ol" : "ul";
      return `<${tag}${block.ordered && (block.start ?? 1) !== 1 ? ` start="${block.start}"` : ""}>${block.items.map(({ checked, children }) => {
        const [first, ...more] = children;
        // One line needs no paragraph of its own, which would stand apart from its marker.
        const words = !block.loose && first?.type === "paragraph" ? inlineHtml(first.content) + blocksHtml(more) : blocksHtml(children);
        return `<li>${checked === undefined ? "" : checked ? "☑ " : "☐ "}${words}</li>`;
      }).join("")}</${tag}>`;
    }
    case "codeBlock": return `<pre><code>${escaped(block.code)}</code></pre>`;
    case "math": return `<p>${escaped(block.tex)}</p>`;
    case "table": {
      const row = (cells: typeof block.head, tag: "th" | "td") => {
        let at = 0;
        return `<tr>${cells.map(({ content, colspan }) => {
          const align = block.align?.[at] ?? "none";
          at += colspan ?? 1;
          return `<${tag}${colspan && colspan > 1 ? ` colspan="${colspan}"` : ""} style="${CELL}${align === "none" ? "left" : align}">${inlineHtml(content)}</${tag}>`;
        }).join("")}</tr>`;
      };
      return `<table style="border-collapse:collapse">${block.head.length ? `<thead>${row(block.head, "th")}</thead>` : ""}<tbody>${(block.rows ?? []).map((cells) => row(cells, "td")).join("")}</tbody></table>`;
    }
    case "rule": return "<hr>";
    case "details": return `<p>${inlineHtml(block.summary)}</p>${blocksHtml(block.children)}`;
    case "custom": return block.children ? blocksHtml(block.children) : `<p>${block.content ? inlineHtml(block.content) : escaped(block.text ?? "")}</p>`;
  }
};
const blocksHtml = (blocks: TextViewBlock[]) => blocks.map(blockHtml).join("");

/** A reply as people paste it, and not in the marks that Setall writes it with. */
export function copiedOf(document: TextViewDocument): Copied {
  const notes = document.footnotes ?? [];
  return {
    text: [blocksText(document.blocks), ...notes.map(({ index, children }) => `[${index}] ${blocksText(children, "\n")}`)].filter(Boolean).join("\n\n"),
    html: blocksHtml(document.blocks) + notes.map(({ index, children }) => `<p>[${index}] ${inlineHtml([{ type: "text", text: blocksText(children, "\n") }])}</p>`).join(""),
  };
}
