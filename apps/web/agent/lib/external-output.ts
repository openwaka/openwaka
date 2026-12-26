import { randomUUID } from "node:crypto";
import { toolOutput, type ToolContext, type ToolModelOutput, type ToolModelOutputContext } from "eve/tools";

import { recordSeenEvidence } from "./research-grounding";
import { record } from "./tool-support";
import { SHARED_RESULTS, workspaceDirectory } from "./workspace";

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

function jqKey(path: string, key: string) {
  return /^[A-Za-z_]\w*$/.test(key) ? `${path}.${key}` : `${path || "."}[${JSON.stringify(key)}]`;
}

function resultList(data: unknown, path: string): { rows: unknown[]; path: string } | undefined {
  if (Array.isArray(data)) return { rows: data, path };
  const object = record(data);
  if (!object) return;
  for (const key of ["items", "results", "local_results", "rows", "records", "list", "entries", "hits", "actions", "tools", "creators", "users", "posts", "videos", "data"]) {
    if (Array.isArray(object[key])) return { rows: object[key], path: jqKey(path, key) };
  }
  for (const key of ["data", "result", "response", "output"]) {
    const nested = resultList(object[key], jqKey(path, key));
    if (nested) return nested;
  }
  // A single-field wrapper can name its list after the resource. An array on a
  // detailed record (e.g. a profile's tags) is not the result list.
  const entries = Object.entries(object);
  if (entries.length === 1 && Array.isArray(entries[0][1])) return { rows: entries[0][1], path: jqKey(path, entries[0][0]) };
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

/**
 * `path` is the jq path of `data` in the saved file, which holds the whole tool output. The model writes its filter from
 * this summary, so `dataPath` leads to exactly what the count, fields and samples describe.
 */
export function summarizeResult(data: unknown, path = "", previewChars = 240) {
  if (typeof data === "string") {
    const lines = data.split(/\r?\n/);
    if (lines.at(-1) === "") lines.pop();
    return { count: lines.length, fields: [], samples: lines.slice(0, 3).map((line) => clipped(line, previewChars)) };
  }
  const list = resultList(data, path);
  const rows = list?.rows ?? [data ?? null];
  return {
    dataPath: (list?.path ?? path) || ".",
    count: list?.rows.length, fields: fieldNames(rows, previewChars),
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
      const directory = workspace === "/team/workspace" ? SHARED_RESULTS : workspace;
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
