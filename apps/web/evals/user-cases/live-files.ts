import { createHash } from "node:crypto";
import type { EveEvalTurn } from "eve/evals";
import { CHAT_UPLOAD_PART_BYTES } from "@waka/protocol/chat-upload-limits";
import { contains, id, type Web } from "./fixture";
import type { Live } from "./live";
import { blobs, route, seedDoc } from "./storage";

export const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export async function attach(f: Live, web: Web, name: string, bytes: Buffer, type = "text/csv") {
  const orgId = web.actor.orgId, upload = id(), parts = Math.ceil(bytes.length / CHAT_UPLOAD_PART_BYTES);
  for (let i = 0; i < parts; i++) {
    const query = new URLSearchParams({ upload, name, type, part: String(i), parts: String(parts) });
    const res = await route("orgs/[orgId]/uploads", { orgId }, web.cookie, { method: "POST", query: "?" + query,
      body: new Uint8Array(bytes.subarray(i * CHAT_UPLOAD_PART_BYTES, (i + 1) * CHAT_UPLOAD_PART_BYTES)) });
    if (!res.ok) throw new Error("Upload failed " + res.status);
    const file = await res.json();
    if (i + 1 < parts) {
      f.check(file.received, name + " part acknowledged", i);
      continue;
    }
    const hash = digest(bytes).slice(0, 24);
    const download = await route("orgs/[orgId]/uploads/[hash]/[filename]", { orgId, hash, filename: name }, web.cookie);
    f.check(file.url.includes(hash) && file.filename === name && download.ok &&
      digest(new Uint8Array(await download.arrayBuffer())) === digest(bytes), name + " assembled bytes");
    const keys = [];
    for await (const entry of (await blobs(f)).objects().list(orgId + "/")) keys.push(entry.key);
    f.check(!keys.some(k => k.includes(upload)) && keys.filter(k => k.endsWith("/" + hash + "/" + name)).length === 1,
      name + " one file and no partial blobs");
    return { type: "file", ...file };
  }
  throw new Error("Empty fixture file");
}

export function reads(turn: EveEvalTurn, filename: string, required = true) {
  return turn.toolCalls.some(c => ["bash", "read_file", "search_files"].includes(c.name) &&
    (!required || c.status === "completed") && (contains(c.input, filename) || contains(c.output, filename)));
}

export async function reports(f: Live, web: Web, title: string, publish = false) {
  const { readDocPdf } = await import("../../../../packages/db/src/docs");
  const store = await blobs(f);
  async function create(mark: string) {
    const original = await seedDoc(f, web.actor, mark + " 1", { title });
    const docId = original.doc.id;
    const latest = await seedDoc(f, web.actor, mark + " 2", { docId, expectedVersion: 1 });
    const pdf = (n: number) => Buffer.from("%PDF-1.4\n" + mark + " " + n + "\n%%EOF");
    for (const version of [1, 2])
      await readDocPdf({ blobs: store, userId: web.actor.userId, docId, version }, async () => pdf(version));
    if (publish) {
      const res = await route("orgs/[orgId]/docs/[docId]", { orgId: web.actor.orgId, docId }, web.cookie,
        { method: "PATCH", body: JSON.stringify({ visibility: "public", confirmPublic: true }) });
      if (!res.ok) throw new Error("Public fixture setup failed");
    }
    const url = (publish ? "https://docs.example.test" : f.setup.slack.origin) + "/p/" + docId;
    f.urls(url);
    const read = (path: string) => route("docs/[docId]" + path, { docId, name: "data.csv" }, "",
      { query: "?" + (path === "/file" ? "inline=1&" : "") + "snapshot=" + latest.version.sourceSha256 });
    const state = () => f.sql('SELECT d.visibility,v.number,v."sourceSha256" FROM doc d JOIN doc_version v ON v."docId"=d.id WHERE d.id=$1 ORDER BY v.number', docId);
    return { docId, url, read, state, pdf, mark };
  }
  return [await create("East 31"), await create("West 46")];
}
