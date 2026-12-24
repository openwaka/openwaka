import { defineDynamic, defineTool, toolOutput, type ToolModelOutputContext } from "eve/tools";
import { webFetch } from "eve/tools/web_fetch";

import { externalOutput, summarizeResult, type OutputSession } from "../lib/external-output";

type WebFetchResult = { url: string; contentType: string; content: string; truncated: boolean };

// A web page that renders with JavaScript comes back as little more than its
// title, and bot walls come back as 403/Cloudflare block pages. Without a hint
// the model treats the page as read and fills the rest from memory.
const EMPTY_PAGE_CHARS = 200;
const BLOCKED_PAGE_MAX_CHARS = 4_000;
const EMPTY_PAGE_NOTE = "[Almost no text came back: this page probably needs a browser to show its content. "
  + "Treat it as not opened. Do not fill in its details from memory; say you could not open it.]";
const BLOCKED_PAGE_NOTE = "[This page blocked automated access or returned an error. "
  + "Treat it as not opened. Do not fill in its details, prices, or limits from memory; search another source or say you could not open it.]";

const HTTP_BLOCK_PATTERN = /^\s*Request failed with status code:\s*(?:401|403|429|5\d\d)\b/i;
const BOT_WALL_PATTERNS = [
  /attention required[\s\S]{0,200}(?:you have been blocked|cloudflare)/i,
  /sorry,\s*you have been blocked[\s\S]{0,200}unable to access/i,
  /just a moment\.\.\.[\s\S]{0,300}(?:enable javascript|verify you are human|cloudflare)/i,
  /access denied[\s\S]{0,200}(?:don't have permission|reference #)/i,
  /enable javascript and cookies to continue/i,
];

function emptyHtmlPage(output: unknown): boolean {
  if (!output || typeof output !== "object") return false;
  const { content, contentType } = output as Partial<WebFetchResult>;
  return typeof content === "string" && typeof contentType === "string"
    && /html/i.test(contentType) && content.trim().length < EMPTY_PAGE_CHARS;
}

function blockedPage(output: unknown): boolean {
  if (!output || typeof output !== "object") return false;
  const { content } = output as Partial<WebFetchResult>;
  if (typeof content !== "string") return false;
  const trimmed = content.trim();
  if (HTTP_BLOCK_PATTERN.test(trimmed)) return true;
  return trimmed.length <= BLOCKED_PAGE_MAX_CHARS && BOT_WALL_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function inline(output: WebFetchResult, ctx?: ToolModelOutputContext) {
  if (blockedPage(output)) return toolOutput.text(`${output.content.trim()}\n\n${BLOCKED_PAGE_NOTE}`);
  if (emptyHtmlPage(output)) return toolOutput.text(`${output.content.trim()}\n\n${EMPTY_PAGE_NOTE}`);
  return webFetch.toModelOutput!(output, ctx);
}

export function webFetchTool(session: OutputSession) {
  return defineTool({
    ...webFetch,
    toModelOutput: externalOutput({
      session, folder: "web_fetch", inline,
      metadata: ({ truncated }) => ({ sourceTruncated: truncated }),
      summarize: ({ content }) => summarizeResult(content),
    }),
  });
}

export default defineDynamic(({ session }) => webFetchTool(session));
