import { defineDynamic, defineTool, toolOutput, type ToolModelOutputContext } from "eve/tools";
import { webFetch } from "eve/tools/web_fetch";

import { externalOutput, summarizeResult, type OutputSession } from "../lib/external-output";

type WebFetchResult = { url: string; contentType: string; content: string; truncated: boolean };

// A web page that renders with JavaScript comes back as little more than its
// title. Without a hint the model treats the page as read and fills the rest
// from memory.
const EMPTY_PAGE_CHARS = 200;
const EMPTY_PAGE_NOTE = "[Almost no text came back: this page probably needs a browser to show its content. "
  + "Treat it as not opened. Do not fill in its details from memory; say you could not open it.]";

function emptyHtmlPage(output: unknown): output is WebFetchResult {
  if (!output || typeof output !== "object") return false;
  const { content, contentType } = output as Partial<WebFetchResult>;
  return typeof content === "string" && typeof contentType === "string"
    && /html/i.test(contentType) && content.trim().length < EMPTY_PAGE_CHARS;
}

function inline(output: WebFetchResult, ctx?: ToolModelOutputContext) {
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
