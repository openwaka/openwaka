import { db, LocalDirObjectStore, readListedObject, type ObjectStore } from "@waka/db";
import { sql } from "drizzle-orm";
import { MemoryDocumentConflictError, type MemoryDocumentBackend } from "eve/memory/file";

import type { MemorySlot } from "./memory-scope";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";

/** Above the topic documents a scope may create (TOPIC_DOCUMENTS in team-memory.ts), which racing saves can pass by a few. */
const MAX_LISTED_TOPICS = 256;

function version(etag: string) {
  if (!etag) throw new Error("Memory storage returned an empty ETag.");
  return etag;
}

const encode = (value: string) => Buffer.from(value).toString("base64url");
const decode = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);

function documentPath(key: string) {
  const environment = process.env.VERCEL_TARGET_ENV || process.env.VERCEL_ENV || "local";
  const branch = process.env.VERCEL_GIT_COMMIT_REF || process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_URL;
  if (environment === "preview" && !branch) throw new Error("A preview identity is required for memory storage.");
  const partition = environment === "preview" ? [environment, branch] : [environment];
  return `_eve-memory/v1/${encode(JSON.stringify(partition))}/${encode(key)}`;
}

/** A topic document sits under its slot document's path without `.md`, so deleting that prefix removes every topic. */
function topicPrefix(key: string) {
  return `${documentPath(key)}/`;
}

function objectPath(key: string, topic?: string) {
  return topic === undefined ? `${documentPath(key)}.md` : `${topicPrefix(key)}${encode(topic)}.md`;
}

async function observe<T>(slot: MemorySlot, operation: string, run: () => Promise<T>) {
  const start = performance.now();
  let outcome = "ok";
  try {
    return await run();
  } catch (error) {
    outcome = MemoryDocumentConflictError.is(error) ? "conflict" : "error";
    throw error;
  } finally {
    console.info(JSON.stringify({ event: "waka.agent.memory", slot, operation, outcome, durationMs: Math.round(performance.now() - start) }));
  }
}

/**
 * Eve's opaque scope key already includes its deployment, Preview branch, slot and audience. With a topic, the
 * backend reads and writes that topic's document of the scope instead of the scope's own document.
 */
export function memoryBackend(
  objects: () => ObjectStore = () => workspaceBlobStore().objects(),
  authorizeMutation?: () => Promise<void>,
  slot?: MemorySlot,
  topic?: string,
): MemoryDocumentBackend {
  const backend: MemoryDocumentBackend = {
    async read({ key, signal }) {
      signal.throwIfAborted();
      const file = await objects().get(objectPath(key, topic), signal);
      return file && { content: decode(file.bytes), version: version(file.meta.etag) };
    },
    async write({ key, expectedVersion, content, signal }) {
      const store = objects();
      const path = objectPath(key, topic);
      const replace = async () => {
        await authorizeMutation?.();
        signal.throwIfAborted();
        return store.put(path, Buffer.from(content), {
          ...(expectedVersion === null ? { ifAbsent: true } : { ifMatch: expectedVersion }),
          contentType: "text/markdown; charset=utf-8", signal,
        });
      };
      // LocalDirObjectStore checks the old ETag before renaming. Serialize that pair
      // across dev processes. S3 checks the precondition atomically in its PUT.
      const result = store instanceof LocalDirObjectStore ? await db.transaction(async tx => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${path}, 0))`);
        return replace();
      }) : await replace();
      if (result.status === "precondition_failed") throw new MemoryDocumentConflictError(key);
      return { content, version: version(result.etag) };
    },
  };
  if (!slot) return backend;
  return {
    read: input => observe(slot, "read", () => backend.read(input)),
    write: input => observe(slot, "write", () => backend.write(input)),
  };
}

/** Every topic document of one scope, sorted by topic. Documents unchanged since the last read come from the object cache. */
export async function readMemoryTopics(
  key: string, signal: AbortSignal, slot: MemorySlot, objects: () => ObjectStore = () => workspaceBlobStore().objects(),
): Promise<{ topic: string; content: string }[]> {
  return observe(slot, "list", async () => {
    const store = objects();
    const prefix = topicPrefix(key);
    const listed = [];
    for await (const item of store.list(prefix, { limit: MAX_LISTED_TOPICS, signal })) {
      if (item.key.endsWith(".md")) listed.push(item);
    }
    const documents = await Promise.all(listed.map(async item => {
      // A document replaced since the listing is read again; one deleted since then is skipped.
      const bytes = await readListedObject(store, item.key, item.etag, signal) ?? (await store.get(item.key, signal))?.bytes;
      const topic = Buffer.from(item.key.slice(prefix.length, -".md".length), "base64url").toString();
      return bytes ? [{ topic, content: decode(bytes) }] : [];
    }));
    return documents.flat().sort((a, b) => (a.topic < b.topic ? -1 : a.topic > b.topic ? 1 : 0));
  });
}
