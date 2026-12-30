import { fileScopePrefix, openChannelSecret, sealChannelSecret } from "@waka/db";

import { hasMemoryStorage, workspaceBlobStore } from "./blob-runtime";
import { memberFileResponse } from "./chat-file";
import { requireOrgMember } from "./org-context";

/** `path` is where a file is under the open folder, when its name alone does not say so. */
type Entry = { name: string; path?: string; kind: "directory" | "file"; size: number | null; updatedAt: string | null };
export type WorkspaceListing = { available: boolean; entries: Entry[]; next: string | null };

// Drafts mix user work with automatic tool dumps. Only these ordinary file trees are browsable.
const roots = ["inbox", "outputs"];
// Uploads (chat-upload.ts, whatsapp-files.ts) and files sent in web chat (chat-file.ts) are stored one per folder named
// after their hash. Here the files are listed, not those folders.
const hashed = ["workspace/inbox", "workspace/outputs/shared"];
const hashFolder = /^(?:[a-f0-9]{24}|[a-f0-9]{64})$/;
const PAGE = 100;
function safePath(path: string) {
  return path.length <= 1024 && path.isWellFormed() && !/[\\\p{Cc}\p{Cf}]/u.test(path)
    && path.split("/").every(part => part.length > 0 && !part.startsWith("."));
}

/** Lists and downloads use the same allowlist and live membership check. No request field selects a user. */
export async function workspaceFiles(request: Request, orgId: string, download = false): Promise<Response> {
  const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "private, no-store" } });
  const missing = () => reply({ error: "not_found" }, 404);
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return ctx.status === 401 ? reply({ error: "unauthorized" }, 401) : missing();
  const query = new URL(request.url).searchParams;
  if ([...query.keys()].some(key => !["space", "path", "cursor"].includes(key))
    || [...new Set(query.keys())].some(key => query.getAll(key).length !== 1)) return missing();
  const space = query.get("space");
  const path = query.get("path") ?? "workspace";
  const parts = path.split("/");
  if ((space !== "team" && space !== "personal") || !safePath(path) || parts[0] !== "workspace"
    || (parts.length > 1 && !roots.includes(parts[1])) || (download && parts.length < 3)) return missing();
  const base = fileScopePrefix(space === "team" ? { kind: "org", organizationId: orgId }
    : { kind: "user", organizationId: orgId, userId: ctx.actor.userId });
  if (!hasMemoryStorage()) return download ? missing() : reply({ available: false, entries: [], next: null });
  if (download) {
    if (query.has("cursor")) return missing();
    return await memberFileResponse(request, base + path, parts.at(-1)!, undefined, true) ?? missing();
  }
  if (path === "workspace") {
    if (query.has("cursor")) return missing();
    return reply({ available: true, entries: roots.map(name => ({ name, kind: "directory", size: null, updatedAt: null })), next: null });
  }
  const prefix = base + path + "/";
  let phase = "directories", after: string | undefined;
  const cursor = query.get("cursor");
  if (cursor !== null) {
    try {
      if (cursor.length > 8192) return missing();
      const parsed = JSON.parse(openChannelSecret(cursor));
      if (parsed.purpose !== "workspace-files" || parsed.prefix !== prefix || !["directories", "files"].includes(parsed.phase)
        || (parsed.after !== undefined && (typeof parsed.after !== "string" || !parsed.after.startsWith(prefix) || parsed.after.length > 2048))) return missing();
      phase = parsed.phase;
      after = parsed.after;
    } catch { return missing(); }
  }
  const objects = workspaceBlobStore().objects();
  const entries: Entry[] = [];
  let more = true;
  if (hashed.includes(path)) {
    // Without a delimiter, one request returns the files of many hash folders. An ordinary folder is listed once and
    // skipped, which takes one more request, so a page stops after a few of them.
    for (let scan = 0; scan < 10 && entries.length < PAGE && more; scan++) {
      let past = false, seen = 0;
      for await (const item of objects.list(prefix, { after, limit: PAGE + 1 })) {
        if (entries.length === PAGE) { past = true; break; }
        seen += 1;
        const inside = item.key.slice(prefix.length);
        const [first, ...rest] = inside.split("/");
        if (rest.length && !(rest.length === 1 && hashFolder.test(first))) {
          if (safePath(first)) entries.push({ name: first, kind: "directory", size: null, updatedAt: null });
          after = `${prefix}${first}/\u{10FFFF}`;
          past = true;
          break;
        }
        if (safePath(inside)) entries.push({ name: rest[0] ?? first, ...(rest.length && { path: inside }), kind: "file", size: item.size, updatedAt: item.mtime.toISOString() });
        after = item.key;
      }
      more = past || seen > PAGE;
    }
  } else {
    // Two bounded passes put all directories before files, even across pages. A page goes on to the files when the folders do not fill it. Empty filtered pages
    // still carry a cursor: never scan an arbitrarily large prefix in one HTTP request.
    for (let scan = 0; scan < 4 && entries.length < PAGE && more; scan++) {
      const page = await objects.listDirectoryPage(prefix, after);
      if (phase === "directories") {
        for (const key of page.prefixes) {
          if (!key.startsWith(prefix)) continue;
          const name = key.slice(prefix.length, -1);
          if (!name.includes("/") && safePath(name)) entries.push({ name, kind: "directory", size: null, updatedAt: null });
        }
      } else {
        for (const item of page.objects) {
          if (!item.key.startsWith(prefix)) continue;
          const name = item.key.slice(prefix.length);
          if (!name.includes("/") && safePath(name)) entries.push({ name, kind: "file", size: item.size, updatedAt: item.mtime.toISOString() });
        }
      }
      after = page.next ?? undefined;
      if (!page.next) {
        if (phase === "directories") phase = "files";
        else more = false;
      }
    }
  }
  entries.sort((a, b) => a.kind !== b.kind ? (a.kind === "directory" ? -1 : 1) : a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  // The storage boundary may be a hidden name; never expose it in a readable cursor.
  return reply({ available: true, entries, next: more ? sealChannelSecret(JSON.stringify({ purpose: "workspace-files", prefix, phase, after })) : null });
}
