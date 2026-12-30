import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { fstatSync, statSync, readdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { after, describe, it } from "node:test";

import { LocalDirObjectStore, ObjectTooLargeError, S3ObjectStore, contentEtag, type ObjectStore } from "./object-store.ts";
import { MemoryObjectStore } from "@waka/db/testing";
import { S3BlobStore, readS3BlobConfig } from "./s3-blob-store.ts";

async function keysUnder(store: ObjectStore, prefix: string, limit?: number): Promise<string[]> {
  const keys: string[] = [];
  for await (const item of store.list(prefix, limit === undefined ? {} : { limit })) keys.push(item.key);
  return keys;
}

/** What the path-addressed filesystem relies on, for every store. */
function contract(name: string, makeStore: () => ObjectStore, options: { skip?: boolean } = {}) {
  describe(name, { skip: options.skip }, () => {
    const root = `waka-test/${randomBytes(6).toString("hex")}`;

    it("reads back bytes, content type and metadata, and reports a missing key as absent", async () => {
      const store = makeStore();
      const key = `${root}/read/报告 v1.txt`;
      assert.equal(await store.get(key), null);
      assert.equal(await store.head(key), null);
      const bytes = randomBytes(20_000);
      const put = await store.put(key, bytes, { contentType: "text/plain", metadata: { sha256: "abc", mode: "420" } });
      assert.deepEqual(put, { status: "written", etag: contentEtag(bytes) });
      const stream = await store.openStream(key);
      assert.equal(stream?.size, bytes.length);
      assert.deepEqual(Buffer.from(await new Response(stream!.body).arrayBuffer()), bytes);
      const read = await store.get(key);
      assert.deepEqual(Buffer.from(read!.bytes), bytes);
      assert.equal(read!.meta.size, bytes.byteLength);
      assert.equal(read!.meta.contentType, "text/plain");
      assert.deepEqual(read!.meta.metadata, { sha256: "abc", mode: "420" });
      const head = await store.head(key);
      assert.equal(head!.size, bytes.byteLength);
      assert.equal(head!.etag, contentEtag(bytes));
      assert.deepEqual(head!.metadata, { sha256: "abc", mode: "420" });
      await store.delete(key);
      await store.delete(key);
      assert.equal(await store.get(key), null);
    });

    it("skips the bytes when the object still has the etag the caller holds", async () => {
      const store = makeStore();
      const key = `${root}/unless/file`;
      assert.equal(await store.getUnlessMatch(key, '"none"'), null);
      const first = await store.put(key, Buffer.from("v1"));
      const etag = first.status === "written" ? first.etag : "";
      assert.equal(await store.getUnlessMatch(key, etag), "unchanged");
      assert.equal(Buffer.from((await store.get(key, undefined, etag))!.bytes).toString(), "v1");
      await store.put(key, Buffer.from("v2"));
      assert.equal(await store.get(key, undefined, etag), null);
      const changed = await store.getUnlessMatch(key, etag);
      assert.ok(changed && changed !== "unchanged");
      assert.equal(Buffer.from(changed.bytes).toString(), "v2");
      assert.equal(changed.meta.etag, contentEtag(Buffer.from("v2")));
      await store.delete(key);
    });

    it("creates only when absent", async () => {
      const store = makeStore();
      const key = `${root}/absent/file`;
      assert.equal((await store.put(key, Buffer.from("first"), { ifAbsent: true })).status, "written");
      assert.equal((await store.put(key, Buffer.from("second"), { ifAbsent: true })).status, "precondition_failed");
      assert.equal(Buffer.from((await store.get(key))!.bytes).toString(), "first");
      await store.delete(key);
    });

    it("overwrites only while the etag still matches", async () => {
      const store = makeStore();
      const key = `${root}/match/file`;
      const first = await store.put(key, Buffer.from("v1"));
      assert.equal(first.status, "written");
      const etag1 = first.status === "written" ? first.etag : "";
      const second = await store.put(key, Buffer.from("v2"), { ifMatch: etag1 });
      assert.equal(second.status, "written");
      assert.notEqual(second.status === "written" && second.etag, etag1);
      assert.equal((await store.put(key, Buffer.from("v3"), { ifMatch: etag1 })).status, "precondition_failed");
      assert.equal(Buffer.from((await store.get(key))!.bytes).toString(), "v2");
      await store.delete(key);
      assert.equal((await store.put(key, Buffer.from("v4"), { ifMatch: etag1 })).status, "precondition_failed");
      assert.equal(await store.get(key), null);
    });

    it("copies bytes and metadata, or replaces the metadata, and reports a missing or changed source", async () => {
      const store = makeStore();
      const source = `${root}/copy/源 文件.bin`;
      const target = `${root}/copy/to/target.bin`;
      const bytes = randomBytes(5_000);
      await store.put(source, bytes, { contentType: "application/pdf", metadata: { sha256: "def" } });
      assert.deepEqual(await store.copy(source, target), { status: "copied", etag: contentEtag(bytes) });
      const copied = await store.get(target);
      assert.deepEqual(Buffer.from(copied!.bytes), bytes);
      assert.equal(copied!.meta.contentType, "application/pdf");
      assert.deepEqual(copied!.meta.metadata, { sha256: "def" });

      assert.deepEqual(await store.copy(`${root}/copy/missing`, target), { status: "missing" });
      assert.deepEqual(await store.copy(source, target, { ifSourceMatch: '"stale"' }), { status: "precondition_failed" });
      assert.equal((await store.copy(source, target, { ifSourceMatch: contentEtag(bytes) })).status, "copied");

      // In place, with new metadata: how a mode or a time is changed without sending the bytes again.
      const replaced = await store.copy(source, source, { replace: { contentType: "text/plain", metadata: { sha256: "def", mode: "493" } } });
      assert.equal(replaced.status, "copied");
      const after = await store.head(source);
      assert.equal(after!.contentType, "text/plain");
      assert.deepEqual(after!.metadata, { sha256: "def", mode: "493" });
      assert.equal(after!.etag, contentEtag(bytes));
      await store.deleteMany([source, target]);
    });

    it("lists a prefix in key order with sizes, stops at a limit, and deletes many", async () => {
      const store = makeStore();
      const base = `${root}/list`;
      const names = ["b.txt", "a/2.txt", "a/1.txt", "a/sub/", "c d.txt"];
      for (const name of names) await store.put(`${base}/${name}`, Buffer.from(name));
      await store.put(`${base}-other/x.txt`, Buffer.from("x"));
      assert.deepEqual(await keysUnder(store, `${base}/`), [`${base}/a/1.txt`, `${base}/a/2.txt`, `${base}/a/sub/`, `${base}/b.txt`, `${base}/c d.txt`]);
      assert.deepEqual(await keysUnder(store, `${base}/a/`), [`${base}/a/1.txt`, `${base}/a/2.txt`, `${base}/a/sub/`]);
      assert.deepEqual(await keysUnder(store, `${base}/`, 2), [`${base}/a/1.txt`, `${base}/a/2.txt`]);
      assert.deepEqual(await keysUnder(store, `${base}/missing/`, 1), []);
      const sizes = new Map<string, number>();
      for await (const item of store.list(`${base}/`)) sizes.set(item.key, item.size);
      assert.equal(sizes.get(`${base}/b.txt`), 5);
      assert.equal(sizes.get(`${base}/a/sub/`), 6);
      await store.deleteMany([...(await keysUnder(store, `${base}/`)), `${base}-other/x.txt`]);
      assert.deepEqual(await keysUnder(store, `${base}`), []);
    });

    it("lists one level: the objects in a prefix and the prefixes below it", async () => {
      const store = makeStore();
      const base = `${root}/dir`;
      for (const name of ["b.txt", "a/2.txt", "a/1.txt", "a/sub/", "a/sub/deep/x.txt", "empty/", "c d.txt"]) {
        await store.put(`${base}/${name}`, Buffer.from(name));
      }
      const top = await store.listDirectory(`${base}/`);
      assert.deepEqual(top.objects.map((item) => item.key), [`${base}/b.txt`, `${base}/c d.txt`]);
      assert.deepEqual(top.objects.map((item) => item.size), [5, 7]);
      assert.deepEqual(top.prefixes, [`${base}/a/`, `${base}/empty/`]);
      const inner = await store.listDirectory(`${base}/a/`);
      assert.deepEqual(inner.objects.map((item) => item.key), [`${base}/a/1.txt`, `${base}/a/2.txt`]);
      assert.deepEqual(inner.prefixes, [`${base}/a/sub/`]);
      // A key that ends with a slash is the marker of an empty directory: it is listed inside its own prefix.
      const marker = await store.listDirectory(`${base}/empty/`);
      assert.deepEqual(marker.objects.map((item) => item.key), [`${base}/empty/`]);
      assert.deepEqual(marker.prefixes, []);
      assert.deepEqual(await store.listDirectory(`${base}/none/`), { objects: [], prefixes: [] });
      await store.deleteMany(await keysUnder(store, `${base}/`));
    });

    it("pages direct children without duplicates or descendants", async () => {
      const store = makeStore(), prefix = `${root}/pages/`;
      const names = Array.from({ length: 205 }, (_, i) => `${String(i).padStart(3, "0")}.txt`);
      for (const name of [...names, "nested/a", "nested/b", "目录/child", "报价 #1.txt"]) await store.put(prefix + name, Buffer.from("content"));
      const seen: string[] = [];
      let after: string | undefined;
      do {
        const page = await store.listDirectoryPage(prefix, after);
        assert.ok(page.objects.length + page.prefixes.length <= 100);
        seen.push(...page.objects.map(item => item.key), ...page.prefixes);
        after = page.next ?? undefined;
      } while (after);
      assert.deepEqual(seen.sort(), [...names, "nested/", "目录/", "报价 #1.txt"].map(name => prefix + name).sort());
      assert.deepEqual(await store.listDirectoryPage(prefix + "missing/"), { objects: [], prefixes: [], next: null });
      const rest: string[] = [];
      for await (const item of store.list(prefix, { after: `${prefix}203.txt`, limit: 2 })) rest.push(item.key);
      assert.deepEqual(rest, [`${prefix}204.txt`, `${prefix}nested/a`]);
      await store.deleteMany(await keysUnder(store, prefix));
    });

    it("streams byte ranges with ifMatch and enforces maxBytes on get and getUnlessMatch", async () => {
      const store = makeStore();
      const key = `${root}/bounded.bin`;
      const payload = Buffer.from("0123456789abcdef");
      const put = await store.put(key, payload);
      assert.equal(put.status, "written");

      const ranged = await store.openStream(key, undefined, { range: { start: 3, end: 7 }, ifMatch: put.etag });
      assert.ok(ranged);
      assert.equal(ranged.size, 5);
      assert.equal(await new Response(ranged.body).text(), "34567");

      // Version mismatch or out-of-bounds range returns null cleanly.
      assert.equal(await store.openStream(key, undefined, { range: { start: 0, end: 2 }, ifMatch: '"stale-etag"' }), null);
      assert.equal(await store.openStream(key, undefined, { range: { start: 16, end: 20 } }), null);

      // Bounded get / getUnlessMatch accept within maxBytes and reject above maxBytes.
      const ok = await store.get(key, undefined, put.etag, payload.byteLength);
      assert.ok(ok);
      assert.deepEqual(Buffer.from(ok.bytes), payload);
      await assert.rejects(() => store.get(key, undefined, undefined, payload.byteLength - 1), ObjectTooLargeError);
      assert.equal(await store.getUnlessMatch(key, put.etag, 1), "unchanged");
      await assert.rejects(() => store.getUnlessMatch(key, '"other-etag"', payload.byteLength - 1), ObjectTooLargeError);

      await store.delete(key);
    });
  });
}

contract("MemoryObjectStore", (() => {
  const store = new MemoryObjectStore();
  return () => store;
})());

const localDir = mkdtempSync(path.join(tmpdir(), "waka-object-store-"));
after(() => rmSync(localDir, { recursive: true, force: true }));
// A new instance each time, as the web and the agent are two processes on one directory.
it("local stream cancellation and a pre-aborted read close the file stream", async () => {
  const store = new LocalDirObjectStore(localDir);
  await store.put("cancel-me", randomBytes(512 * 1024));
  const file = statSync(path.join(localDir, createHash("sha256").update("cancel-me").digest("hex")));
  const hasOpenDescriptor = () => readdirSync("/dev/fd").some(fd => {
    try {
      const open = fstatSync(Number(fd));
      return open.dev === file.dev && open.ino === file.ino;
    } catch { return false; } // The descriptor used to enumerate /dev/fd has already closed.
  });
  const opened = await store.openStream("cancel-me");
  assert.ok(hasOpenDescriptor());
  const reader = opened!.body.getReader();
  assert.equal((await reader.read()).done, false);
  await reader.cancel();
  assert.equal((await reader.read()).done, true);
  // Cancellation initiates asynchronous close in the Node file stream.
  const deadline = Date.now() + 2000;
  while (hasOpenDescriptor() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(hasOpenDescriptor(), false);
  await assert.rejects(store.openStream("cancel-me", AbortSignal.abort()), { name: "AbortError" });
  assert.equal(hasOpenDescriptor(), false);
});

contract("LocalDirObjectStore", () => new LocalDirObjectStore(localDir));

describe("S3ObjectStore streaming range and bounded reads", () => {
  it("requests one bounded delimiter page and resumes after the last UTF-8 key", async () => {
    const store = new S3ObjectStore("test-bucket", {
      async send(command: { input: Record<string, unknown> }) {
        assert.deepEqual(command.input, { Bucket: "test-bucket", Prefix: "team/", Delimiter: "/", MaxKeys: 100, StartAfter: "team/earlier" });
        return { Contents: [{ Key: "team/😀", Size: 7, LastModified: new Date(0) }], CommonPrefixes: [{ Prefix: "team/\uffff/" }], IsTruncated: true };
      },
    });
    const page = await store.listDirectoryPage("team/", "team/earlier");
    assert.equal(page.next, "team/😀");
    assert.equal(page.objects[0].size, 7);
    assert.deepEqual(page.prefixes, ["team/\uffff/"]);
  });

  it("starts a listing after a key and continues it with the token alone", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const store = new S3ObjectStore("test-bucket", {
      async send(command: { input: Record<string, unknown> }) {
        sent.push(command.input);
        return sent.length === 1 ? { Contents: [{ Key: "team/b" }], IsTruncated: true, NextContinuationToken: "more" } : { Contents: [{ Key: "team/c" }] };
      },
    });
    const keys: string[] = [];
    for await (const item of store.list("team/", { after: "team/a" })) keys.push(item.key);
    assert.deepEqual(keys, ["team/b", "team/c"]);
    assert.deepEqual(sent.map(({ StartAfter, ContinuationToken }) => [StartAfter, ContinuationToken]), [["team/a", undefined], [undefined, "more"]]);
  });

  it("passes Range and IfMatch to GetObjectCommand and aborts oversized streams before buffering", async () => {
    const sent: Array<Record<string, unknown>> = [];
    let lastStream: Readable | undefined;
    let destroyed = false;
    let chunksPulled = 0;
    const store = new S3ObjectStore("test-bucket", {
      async send(command: { input: Record<string, unknown> }) {
        sent.push(command.input);
        if (command.input.Range) {
          return {
            Body: Readable.from([Buffer.from("3456")]),
            ContentLength: 4,
            ETag: '"v1"',
          };
        }
        if (command.input.Key === "header-too-large") {
          const stream = Readable.from([Buffer.alloc(1024)]);
          lastStream = stream;
          return { Body: stream, ContentLength: 100, ETag: '"v2"' };
        }
        // Unknown ContentLength: stream yields 100 chunks of 64 KB (6.4 MB total), maxBytes = 100 KB.
        const stream = new Readable({
          highWaterMark: 64 * 1024,
          read() {
            chunksPulled += 1;
            if (chunksPulled <= 100) this.push(Buffer.alloc(64 * 1024, 0x61));
            else this.push(null);
          },
          destroy(_err, cb) {
            destroyed = true;
            cb(null);
          },
        });
        lastStream = stream;
        return { Body: stream, ETag: '"v3"' };
      },
    } as never);

    const ranged = await store.openStream("video.mp4", undefined, { range: { start: 3, end: 6 }, ifMatch: '"v1"' });
    assert.ok(ranged);
    assert.equal(await new Response(ranged.body).text(), "3456");
    assert.equal(sent[0]?.Range, "bytes=3-6");
    assert.equal(sent[0]?.IfMatch, '"v1"');

    await assert.rejects(() => store.get("header-too-large", undefined, undefined, 10), ObjectTooLargeError);
    assert.equal(lastStream?.destroyed, true);

    destroyed = false;
    chunksPulled = 0;
    await assert.rejects(() => store.get("stream-too-large", undefined, undefined, 100 * 1024), ObjectTooLargeError);
    assert.equal(destroyed, true);
    assert.ok(chunksPulled <= 4, `expected early abort well before 100 chunks, pulled ${chunksPulled} chunks`);
  });
});

it("reports an individual S3 delete error from an otherwise successful batch response", async () => {
  const keys = ["team/member/person/first.txt", "team/member/person/second.txt"];
  const store = new S3ObjectStore("test", {
    async send(command: { input: { Delete: { Objects: { Key: string }[] } } }) {
      assert.deepEqual(command.input.Delete.Objects, keys.map((Key) => ({ Key })));
      return { Errors: [{ Key: keys[1], Code: "InternalError" }] };
    },
  } as never);
  await assert.rejects(store.deleteMany(keys), /s3_delete_failed InternalError/);
});

const realConfig = process.env.WAKA_REAL_S3 === "1" ? readS3BlobConfig(process.env) : null;
contract(
  "S3ObjectStore on a real bucket",
  () => S3BlobStore.fromConfig(realConfig!).objects(),
  { skip: !realConfig },
);
