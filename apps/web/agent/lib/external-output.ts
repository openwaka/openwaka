import { randomUUID } from "node:crypto";
import { toolOutput, type ToolContext, type ToolModelOutput, type ToolModelOutputContext } from "eve/tools";

import { recordSeenEvidence } from "./research-grounding";
import { record } from "./tool-support";
import { scratchWorkspace, workspaceDirectory } from "./workspace";

const INLINE_RESULT_CHARS = 8_000;
// A search result is a short menu the model must see whole to pick a tool.
export const SEARCH_INLINE_RESULT_CHARS = 12_000;

export type OutputSession = Pick<ToolContext["session"], "auth">;
type OutputOptions<T> = {
  session?: OutputSession;
  folder: "aisa" | "ads" | "social" | "connectors" | "mcp" | "web_fetch" | "bash";
  inlineLimit?: number;
  inline?: (output: T, ctx?: ToolModelOutputContext) => ToolModelOutput | Promise<ToolModelOutput>;
  metadata?: (output: T) => Record<string, unknown>;
  summarize?: (output: T) => Record<string, unknown>;
};

function resultList(data: unknown): unknown[] | undefined {
  if (Array.isArray(data)) return data;
  const object = record(data);
  if (!object) return;
  for (const key of ["items", "results", "local_results", "rows", "records", "list", "entries", "hits", "actions", "tools", "creators", "users", "posts", "videos", "data"]) {
    if (Array.isArray(object[key])) return object[key];
  }
  for (const key of ["data", "result", "response", "output"]) {
    const nested = resultList(object[key]);
    if (nested) return nested;
  }
  // A single-field wrapper can name its list after the resource. An array on a
  // detailed record (e.g. a profile's tags) is not the result list.
  const values = Object.values(object);
  if (values.length === 1 && Array.isArray(values[0])) return values[0];
}

function clipped(text: string, limit: number) {
  return text.length <= limit ? text : text.slice(0, limit - 1) + "…";
}

function fieldNames(rows: unknown[], budget: number) {
  const fields = new Set<string>();
  for (const row of rows) {
    const object = record(row);
    if (!object) continue;
    for (const key of Object.keys(object)) {
      const name = clipped(key, 48);
      if (fields.has(name)) continue;
      if (fields.size === 12 || name.length > budget) return [...fields, "…"];
      fields.add(name);
      budget -= name.length;
    }
  }
  return [...fields];
}

export function summarizeResult(data: unknown, previewChars = 240) {
  if (typeof data === "string") {
    const lines = data.split(/\r?\n/);
    if (lines.at(-1) === "") lines.pop();
    return { count: lines.length, fields: [], samples: lines.slice(0, 3).map((line) => clipped(line, previewChars)) };
  }
  const list = resultList(data);
  const rows = list ?? [data ?? null];
  return {
    count: list?.length, fields: fieldNames(rows, previewChars),
    samples: rows.slice(0, 3).map((row) => {
      const json = JSON.stringify(row);
      return json.length <= previewChars ? row : clipped(json, previewChars);
    }),
  };
}

// Eve's offloadContent fixes the directory and summary. Use the same sandbox
// write API as write_file so these results follow the current workspace.
export function externalOutput<T = unknown>(options: OutputOptions<T>) {
  return async (output: T, ctx?: ToolModelOutputContext): Promise<ToolModelOutput> => {
    const json = JSON.stringify(output) ?? "null";
    recordSeenEvidence(json, options.folder === "web_fetch" || options.folder === "aisa");
    const inline = options.inline
      ? await options.inline(output, ctx)
      : toolOutput.json({ ...record(output), untrusted: true });
    if (json.length <= (options.inlineLimit ?? INLINE_RESULT_CHARS)) return inline;

    const metadata = { untrusted: true, ...options.metadata?.(output) };
    const modelResult = (summary: Record<string, unknown>) => inline.type === "error-text"
      ? toolOutput.errorText(JSON.stringify(summary))
      : toolOutput.json(summary);
    let path: string;
    try {
      const sandbox = await ctx?.getSandbox();
      if (!sandbox || !options.session) throw new Error("No session workspace");
      const workspace = await workspaceDirectory({ session: options.session, getSandbox: async () => sandbox });
      // A result in a shared chat can come from one member's personal account. Team files would keep the original for everyone.
      const directory = workspace === "/team/workspace" ? await scratchWorkspace(sandbox) : workspace;
      path = `${directory}/drafts/${options.folder}/${randomUUID()}.json`;
      await sandbox.writeTextFile({ path, content: json });
    } catch {
      return modelResult({
        ...metadata, truncated: true, message: "Could not save the tool result. This preview of the original JSON is truncated.",
        preview: clipped(json, 2_000),
      });
    }
    return modelResult({
      ...metadata, path, ...(options.summarize ? options.summarize(output) : summarizeResult(output)),
      hint: "Use Python or jq in bash to filter the saved tool result and openpyxl to create spreadsheets. Keep the full file out of the conversation.",
    });
  };
}
