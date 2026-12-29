import { fileScopePrefix, type ObjectStore } from "@waka/db";
import { randomUUID } from "node:crypto";
import { hasMemoryStorage, workspaceBlobStore } from "./blob-runtime";
import { rehearse } from "./lesson-rehearsal";
import { requireOrgMember, type OrgActor } from "./org-context";

const maxBytes = 64 * 1024;
const valid = (text: unknown): text is string =>
  typeof text === "string" && !!text.trim() && Buffer.byteLength(text) <= maxBytes;

function key(actor: OrgActor, id: string) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error("Invalid draft.");
  return fileScopePrefix({ kind: "user", organizationId: actor.organizationId, userId: actor.userId })
    + "workspace/outputs/lessons/" + id + "/SKILL.md";
}

export async function saveLesson(objects: ObjectStore, actor: OrgActor, text: string) {
  if (!valid(text)) throw new Error("The draft was empty or longer than 64 KB.");
  const id = randomUUID().replaceAll("-", "");
  const result = await objects.put(key(actor, id), Buffer.from(text), { ifAbsent: true, contentType: "text/markdown" });
  if (result.status !== "written") throw new Error("Unable to save the private draft.");
  return id;
}

export async function lessonDraft(request: Request, orgId: string, id: string) {
  const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
  const auth = await requireOrgMember(request, orgId);
  if (!auth.ok) return reply({ error: auth.error }, auth.status);
  if (!/^[a-f0-9]{32}$/.test(id) || !hasMemoryStorage()) return reply(null, 404);
  const objects = workspaceBlobStore(process.env, orgId).objects();
  const path = key(auth.actor, id);
  if (request.method === "GET") {
    const file = await objects.get(path, request.signal, undefined, maxBytes);
    return file ? reply({ text: Buffer.from(file.bytes).toString(), version: file.meta.etag }) : reply(null, 404);
  }
  if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") return reply(null, 400);
  const body = await request.json().catch(() => null);
  if (typeof body?.version !== "string") return reply(null, 400);
  if (request.method === "POST") {
    if (!valid(body.sample) || body.sample.length > 8000 || Object.keys(body).some(k => k !== "version" && k !== "sample")) return reply(null, 400);
    const file = await objects.get(path, request.signal, undefined, maxBytes);
    if (!file) return reply(null, 404);
    if (file.meta.etag !== body.version) return reply(null, 409);
    try {
      const result = await rehearse(auth.actor, Buffer.from(file.bytes).toString(), body.sample, request.signal);
      return reply(result.preview ? { preview: result.preview } : null, result.status);
    } catch {
      return reply(null, 502);
    }
  }
  if (request.method !== "PUT" || !valid(body.text)) return reply(null, 400);
  const current = await objects.head(path);
  if (!current) return reply(null, 404);
  if (current.etag !== body.version) return reply(null, 409);
  const saved = await objects.put(path, Buffer.from(body.text), { ifMatch: current.etag, contentType: "text/markdown" });
  return saved.status === "written" ? reply({ version: saved.etag }) : reply(null, 409);
}
