import { cjk } from "@streamdown/cjk";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

import { endBareUrls } from "./bare-urls";

/** What a copied reply puts on the clipboard: words that read well anywhere, and the same with its looks for mail and documents. */
export type Copied = { text: string; html: string };

type Node = {
  type: string; value?: string; url?: string; alt?: string | null; depth?: number; ordered?: boolean | null; start?: number | null; spread?: boolean | null;
  checked?: boolean | null; align?: (string | null)[] | null; identifier?: string; children?: Node[];
};

// The page reads a reply with the same rules, so a mark that shows as bold there is none in the copy.
const parser = unified().use(remarkParse).use(cjk.remarkPluginsBefore).use(remarkGfm).use(cjk.remarkPluginsAfter);

const escaped = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Where a link leads outside the page, for Waka names its own files and docs by their path. Null for what is no address there. */
const address = (url: string, origin: string) => /^(?:https?:|mailto:|tel:)/i.test(url) ? url : url.startsWith("/") ? origin + url : null;
/** An address as people write it. */
const bare = (url: string) => url.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/$/, "");
/** A comment is a note to the page. Of other tags the page shows the words. */
const shown = (html: string) => html.replace(/<!--[\s\S]*?-->/g, "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/?[a-z][^>]*>/gi, "");

const MARKS: Record<string, string> = { strong: "strong", emphasis: "em", delete: "s" };
/** A table without lines would come out as words in no order. */
const CELL = "border:1px solid #d6d6d6;padding:4px 8px;text-align:";

function writer(origin: string) {
  const inline = (nodes: Node[] = []): string => nodes.map((node) => {
    switch (node.type) {
      case "break": return "\n";
      case "image": return node.alt || node.url!;
      case "html": return shown(node.value!);
      case "footnoteReference": return `[${node.identifier}]`;
      // The address goes along, or the words alone would lead nowhere.
      case "link": {
        const words = inline(node.children), url = address(node.url!, origin)?.replace(/^(?:mailto|tel):/, "");
        return !url || !words || bare(words) === bare(url) ? words || url || "" : `${words} (${url})`;
      }
      default: return node.value ?? inline(node.children);
    }
  }).join("");
  const inlineHtml = (nodes: Node[] = []): string => nodes.map((node) => {
    switch (node.type) {
      case "break": return "<br>";
      case "inlineCode": return `<code>${escaped(node.value!)}</code>`;
      case "link": { const url = address(node.url!, origin); return url ? `<a href="${escaped(url)}">${inlineHtml(node.children)}</a>` : inlineHtml(node.children); }
      case "strong": case "emphasis": case "delete": return `<${MARKS[node.type]}>${inlineHtml(node.children)}</${MARKS[node.type]}>`;
      default: return escaped(inline([node])).replace(/\n/g, "<br>");
    }
  }).join("");

  const indented = (text: string, by: number) => text.replace(/\n(?=.)/g, `\n${" ".repeat(by)}`);
  const block = (node: Node): string => {
    switch (node.type) {
      case "paragraph": case "heading": return inline(node.children).trim();
      case "blockquote": return blocks(node.children);
      case "list": return node.children!.map(({ checked, children }, index) => {
        const mark = node.ordered ? `${(node.start ?? 1) + index}. ` : "- ";
        return mark + (checked == null ? "" : checked ? "[x] " : "[ ] ") + indented(blocks(children, node.spread ? "\n\n" : "\n"), mark.length);
      }).join(node.spread ? "\n\n" : "\n");
      // A line break within a cell would begin another row.
      case "table": return node.children!.map((row) => row.children!.map((cell) => inline(cell.children).replace(/\s*\n\s*/g, " ")).join("\t")).join("\n");
      case "html": return shown(node.value!).trim();
      case "footnoteDefinition": return `[${node.identifier}] ${blocks(node.children, "\n")}`;
      case "thematicBreak": case "definition": return "";
      default: return node.value ?? blocks(node.children);
    }
  };
  const blocks = (nodes: Node[] = [], between = "\n\n") => nodes.map(block).filter(Boolean).join(between);
  const blockHtml = (node: Node): string => {
    switch (node.type) {
      case "paragraph": return `<p>${inlineHtml(node.children)}</p>`;
      case "heading": return `<h${node.depth}>${inlineHtml(node.children)}</h${node.depth}>`;
      case "blockquote": return `<blockquote>${blocksHtml(node.children)}</blockquote>`;
      case "list": {
        const tag = node.ordered ? "ol" : "ul";
        return `<${tag}${node.ordered && (node.start ?? 1) !== 1 ? ` start="${node.start}"` : ""}>${node.children!.map(({ checked, children = [] }) => {
          const [first, ...more] = children;
          // One line needs no paragraph of its own, which would stand apart from its marker.
          const words = !node.spread && first?.type === "paragraph" ? inlineHtml(first.children) + blocksHtml(more) : blocksHtml(children);
          return `<li>${checked == null ? "" : checked ? "☑ " : "☐ "}${words}</li>`;
        }).join("")}</${tag}>`;
      }
      case "code": return `<pre><code>${escaped(node.value!)}</code></pre>`;
      case "table": return tableOf(node.children!.map((row) => row.children!.map((cell) => inlineHtml(cell.children))), node.align ?? []);
      case "thematicBreak": return "<hr>";
      case "definition": return "";
      default: { const words = block(node); return words && `<p>${escaped(words).replace(/\n/g, "<br>")}</p>`; }
    }
  };
  const blocksHtml = (nodes: Node[] = []) => nodes.map(blockHtml).join("");
  return { blocks, blocksHtml };
}

/** The rows of a table as HTML, the first one as its head. The cells are HTML already. */
function tableOf(rows: string[][], align: (string | null)[] = []): string {
  const row = (cells: string[], tag: "th" | "td") => `<tr>${cells.map((cell, index) => `<${tag} style="${CELL}${align[index] ?? "left"}">${cell}</${tag}>`).join("")}</tr>`;
  const [head = [], ...body] = rows;
  return `<table style="border-collapse:collapse"><thead>${row(head, "th")}</thead><tbody>${body.map((cells) => row(cells, "td")).join("")}</tbody></table>`;
}

/** A reply as people paste it, and not in the marks that Waka writes it with. */
export function copiedReply(markdown: string, origin: string): Copied {
  const { blocks, blocksHtml } = writer(origin);
  const tree = parser.runSync(parser.parse(endBareUrls(markdown))) as Node;
  return { text: blocks(tree.children), html: blocksHtml(tree.children) };
}

/** One table, which a spreadsheet takes apart into cells again. */
export function copiedTable({ headers, rows }: { headers: string[]; rows: string[][] }): Copied {
  const all = [headers, ...rows].map((cells) => cells.map((cell) => cell.replace(/\s+/g, " ")));
  return {
    text: all.map((cells) => cells.join("\t")).join("\n"),
    html: tableOf(all.map((cells) => cells.map(escaped))),
  };
}
