import { workspaceBlobStore } from "@/lib/api/blob-runtime";
import { byteRange, chatFileHeaders, chatFileKey, conversationFileKey } from "@/lib/api/chat-file";
import { json, requireOrgMember } from "@/lib/api/org-context";

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string; hash: string; filename: string }> }) {
  const { orgId, hash, filename } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!/^[a-f0-9]{64}$/.test(hash) || !filename || /[/\\\p{Cc}]/u.test(filename) || filename === "." || filename === "..") {
    return json({ error: "not_found" }, 404);
  }
  const chatId = new URL(request.url).searchParams.get("chat");
  const key = chatId === null ? chatFileKey(orgId, ctx.actor.userId, hash, filename)
    : await conversationFileKey(orgId, ctx.actor.userId, chatId, hash, filename);
  if (!key) return json({ error: "not_found" }, 404);
  const objects = workspaceBlobStore().objects();
  const headers = chatFileHeaders(filename);
  const rangeHeader = headers["accept-ranges"] ? request.headers.get("range") : null;
  if (rangeHeader) {
    let serveFull = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      const meta = await objects.head(key);
      if (!meta) return json({ error: "not_found" }, 404);
      const span = byteRange(rangeHeader, meta.size);
      if (span === "unsatisfiable") {
        return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${meta.size}` } });
      }
      if (!span) {
        serveFull = true;
        break;
      }
      const [start, end] = span;
      const file = await objects.openStream(key, request.signal, {
        range: { start, end },
        ifMatch: meta.etag || undefined,
      });
      if (file) {
        return new Response(file.body, {
          status: 206,
          headers: {
            ...headers,
            "content-range": `bytes ${start}-${end}/${meta.size}`,
            "content-length": String(end - start + 1),
          },
        });
      }
    }
    if (!serveFull) return json({ error: "not_found" }, 404);
  }
  const file = await objects.openStream(key, request.signal);
  if (!file) return json({ error: "not_found" }, 404);
  if (headers["accept-ranges"] && file.size !== undefined) headers["content-length"] = String(file.size);
  return new Response(file.body, { headers });
}
