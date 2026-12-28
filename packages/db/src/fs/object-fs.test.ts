import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";

import { sha256Hex } from "../blob-store.ts";
import { ObjectTooLargeError, contentEtag, type ObjectCopyOptions, type ObjectStore } from "../object-store.ts";
import { MemoryObjectStore, clearObjectCache } from "@waka/db/testing";
import { readListedObject } from "./object-cache.ts";
import type { FileLimits } from "./limits.ts";
import { ObjectFileSystem, fileScopePrefix } from "./object-fs.ts";
import { chatFileScope, type FileScope } from "./scope.ts";

/** A member's space, new for each call. */
function memberScope(organizationId = `org_${randomUUID()}`): FileScope & { kind: "user" } {
  return { kind: "user", organizationId, userId: `user_${randomUUID()}` };
}

function fsFor(scope: FileScope, objects: ObjectStore, limits?: FileLimits) {
  return new ObjectFileSystem({ scope, objects, limits });
}

async function keysOf(objects: ObjectStore, prefix: string): Promise<string[]> {
  const keys: string[] = [];
  for await (const item of objects.list(prefix)) keys.push(item.key.slice(prefix.length));
  return keys;
}

/** Counts the calls that fetch bytes, and can run a hook just before a copy. */
function watched(inner: ObjectStore) {
  const calls = { get: 0, getUnlessMatch: 0, head: 0, list: 0 };
  let beforeCopy: ((sourceKey: string) => Promise<void>) | null = null;
  const store: ObjectStore = {
    get: (key, signal, ifMatch, maxBytes) => (calls.get++, inner.get(key, signal, ifMatch, maxBytes)),
    openStream: (key, signal, options) => inner.openStream(key, signal, options),
    getUnlessMatch: (key, etag, maxBytes) => (calls.getUnlessMatch++, inner.getUnlessMatch(key, etag, maxBytes)),
    head: (key) => (calls.head++, inner.head(key)),
    put: (key, bytes, options) => inner.put(key, bytes, options),
    delete: (key) => inner.delete(key),
    deleteMany: (keys) => inner.deleteMany(keys),
    copy: async (sourceKey: string, targetKey: string, options?: ObjectCopyOptions) => {
      if (beforeCopy) await beforeCopy(sourceKey);
      return inner.copy(sourceKey, targetKey, options);
    },
    list: (prefix, options) => (calls.list++, inner.list(prefix, options)),
    listDirectory: (prefix) => inner.listDirectory(prefix),
    listDirectoryPage: (...args) => inner.listDirectoryPage(...args),
  };
  return { store, calls, onCopy: (hook: typeof beforeCopy) => (beforeCopy = hook) };
}

describe("the space a chat works in", () => {
  it("is the member's personal space in a private chat with them, and the team's space in every other chat", () => {
    const organizationId = "org_1";
    assert.deepEqual(chatFileScope({ organizationId, chatType: "p2p", memberUserId: "user_1" }), { kind: "user", organizationId, userId: "user_1" });
    // A group works in the team's space whoever sent the message.
    assert.deepEqual(chatFileScope({ organizationId, chatType: "group", memberUserId: "user_1" }), { kind: "org", organizationId });
    assert.deepEqual(chatFileScope({ organizationId, chatType: "group", memberUserId: null }), { kind: "org", organizationId });
    // A private chat whose sender is no known member has no personal space to work in.
    assert.deepEqual(chatFileScope({ organizationId, chatType: "p2p", memberUserId: null }), { kind: "org", organizationId });
  });
});

describe("where files are stored", () => {
  it("keeps each file under its own path, with its mode, and a directory as an empty object ending in a slash", async () => {
    const objects = new MemoryObjectStore();
    const scope = memberScope();
    const fs = fsFor(scope, objects);
    assert.equal(fileScopePrefix(scope), `${scope.organizationId}/member/${scope.userId}/`);
    assert.equal(fileScopePrefix({ kind: "org", organizationId: scope.organizationId }), `${scope.organizationId}/team/`);
    await fs.mkdir("/workspace/outputs", { recursive: true });
    await fs.writeFile("/workspace/outputs/报告 v1.txt", "内容");
    await fs.writeFile("/workspace/outputs/copy.txt", "内容");
    assert.deepEqual(await keysOf(objects, fileScopePrefix(scope)), [
      "workspace/",
      "workspace/outputs/",
      "workspace/outputs/copy.txt",
      "workspace/outputs/报告 v1.txt",
    ]);
    const stored = await objects.get(`${fileScopePrefix(scope)}workspace/outputs/报告 v1.txt`);
    assert.equal(Buffer.from(stored!.bytes).toString(), "内容");
    assert.deepEqual(stored!.meta.metadata, { mode: String(0o644) });
    assert.equal(stored!.meta.contentType, "text/plain");
    const marker = (await objects.get(`${fileScopePrefix(scope)}workspace/outputs/`))!.meta;
    assert.equal(marker.contentType, "application/x-directory");
    // Even the default mode is written, as s3fs would otherwise show the directory as 0750.
    assert.deepEqual(marker.metadata, { mode: String(0o755) });
  });

  it("normalizes NFC, clamps traversal, and rejects null bytes, long segments and keys the store cannot hold", async () => {
    const fs = fsFor(memberScope(), new MemoryObjectStore());
    await fs.writeFile("/café.txt", "accent");
    assert.equal(await fs.readFile("/café.txt"), "accent");
    assert.deepEqual(await fs.readdir("/"), ["café.txt"]);
    await fs.writeFile("/root.txt", "root");
    assert.equal(await fs.readFile("/../../root.txt"), "root");
    await assert.rejects(() => fs.readFile("/bad\0.txt"), /null byte/);
    await assert.rejects(() => fs.writeFile(`/${"a".repeat(121)}.txt`, "x"), /path_segment_too_long/);
    // 1024 characters are allowed as a path, but not once they are more than 1024 bytes of key.
    const deep = `/${Array.from({ length: 9 }, () => "文".repeat(100)).join("/")}`;
    await assert.rejects(() => fs.mkdir(deep, { recursive: true }), /path_too_long/);
  });

  it("keeps members, organizations and the organization's and a member's space apart", async () => {
    const objects = new MemoryObjectStore();
    const orgA = `org_${randomUUID()}`;
    const left = memberScope(orgA);
    const leftFs = fsFor(left, objects);
    const sameOrgFs = fsFor(memberScope(orgA), objects);
    const otherOrgFs = fsFor(memberScope(), objects);
    await leftFs.writeFile("/secret.txt", "only-left");
    assert.equal(await sameOrgFs.exists("/secret.txt"), false);
    assert.equal(await otherOrgFs.exists("/secret.txt"), false);

    const orgFs = fsFor({ kind: "org", organizationId: orgA }, objects);
    const userFs = fsFor({ kind: "user", organizationId: orgA, userId: "user_1" }, objects);
    await orgFs.writeFile("/shared.txt", "org-only");
    assert.equal(await leftFs.exists("/shared.txt"), false);
    assert.equal(await userFs.exists("/shared.txt"), false);
    // The same path can live in several scopes at once.
    await orgFs.writeFile("/secret.txt", "org-copy");
    assert.equal(await leftFs.readFile("/secret.txt"), "only-left");
    assert.equal(await orgFs.readFile("/secret.txt"), "org-copy");
    // A member id under another organization is another, empty space: the organization leads the key.
    const forged = fsFor({ kind: "user", organizationId: `org_${randomUUID()}`, userId: left.userId }, objects);
    assert.equal(await forged.exists("/secret.txt"), false);
  });

  it("refuses a file that is too large and a write past the scope's size or its number of entries", async () => {
    const objects = new MemoryObjectStore();
    const tight = fsFor(memberScope(), objects, { maxBytes: 10, quotaScope: 15, quotaOrg: 0, maxPaths: 100 });
    await assert.rejects(() => tight.writeFile("/big.txt", "0123456789X"), /file_too_large/);
    await tight.writeFile("/a.txt", "0123456789");
    await assert.rejects(() => tight.writeFile("/b.txt", "0123456789"), /scope_quota_exceeded/);
    // Replacing a file counts only the difference.
    await tight.writeFile("/a.txt", "x");
    await tight.writeFile("/b.txt", "0123456789");
    await assert.rejects(() => tight.cp("/b.txt", "/c.txt"), /scope_quota_exceeded/);

    const counted = fsFor(memberScope(), objects, { maxBytes: 20, quotaScope: 1000, quotaOrg: 0, maxPaths: 2 });
    await counted.mkdir("/d");
    await counted.writeFile("/d/one.txt", "1");
    await assert.rejects(() => counted.writeFile("/d/two.txt", "2"), /path_limit_exceeded/);
    await assert.rejects(() => counted.mkdir("/e"), /path_limit_exceeded/);
    // Removing makes room again, for this instance and for a new one that measures the scope afresh.
    await counted.rm("/d/one.txt");
    await counted.writeFile("/d/two.txt", "2");
  });
});

describe("directories", () => {
  it("exist while something is in them or after mkdir, and are refused where the rules say so", async () => {
    const objects = new MemoryObjectStore();
    const scope = memberScope();
    const fs = fsFor(scope, objects);
    await assert.rejects(() => fs.writeFile("/missing/a.txt", "x"), /ENOENT/);
    await assert.rejects(() => fs.writeFile("/missing/deeper/a.txt", "x"), /ENOTDIR/);
    await assert.rejects(() => fs.mkdir("/missing/sub"), /ENOENT/);
    await fs.mkdir("/dir");
    await assert.rejects(() => fs.mkdir("/dir"), /EEXIST/);
    await fs.mkdir("/dir", { recursive: true });
    await fs.writeFile("/dir/a.txt", "a");
    await assert.rejects(() => fs.mkdir("/dir/a.txt"), /EEXIST/);
    await assert.rejects(() => fs.writeFile("/dir", "x"), /EISDIR/);
    await assert.rejects(() => fs.readFile("/dir"), /EISDIR/);
    await assert.rejects(() => fs.readdir("/dir/a.txt"), /ENOTDIR/);
    await assert.rejects(() => fs.readdir("/nope"), /ENOENT/);
    await assert.rejects(() => fs.writeFile("/dir/a.txt/b", "x"), /ENOENT|ENOTDIR/);
    assert.equal((await fs.stat("/dir")).isDirectory, true);
    assert.equal((await fs.stat("/")).isDirectory, true);
    await assert.rejects(() => fs.stat("/nope"), /ENOENT/);

    // A directory that exists only through an object below it: what another writer or a mount leaves.
    await objects.put(`${fileScopePrefix(scope)}implied/deep/file.txt`, Buffer.from("x"));
    const other = fsFor(scope, objects);
    assert.equal(await other.exists("/implied"), true);
    assert.equal((await other.stat("/implied/deep")).isDirectory, true);
    assert.deepEqual(await other.readdir("/implied"), ["deep"]);
    assert.deepEqual(
      (await other.readdirWithFileTypes("/")).map((entry) => [entry.name, entry.isDirectory]),
      [["dir", true], ["implied", true]],
    );
  });

  it("removes a file, an empty directory, and a full one only when asked to", async () => {
    const objects = new MemoryObjectStore();
    const scope = memberScope();
    const fs = fsFor(scope, objects);
    await fs.mkdir("/a_b");
    await fs.writeFile("/a_b/file.txt", "one");
    await fs.mkdir("/aXb");
    await fs.writeFile("/aXb/file.txt", "two");
    await fs.mkdir("/empty");
    await assert.rejects(() => fs.rm("/"), /EPERM/);
    await assert.rejects(() => fs.rm("/nope"), /ENOENT/);
    await fs.rm("/nope", { force: true });
    await assert.rejects(() => fs.rm("/a_b"), /ENOTEMPTY/);
    await fs.rm("/empty");
    assert.equal(await fs.exists("/empty"), false);
    await fs.rm("/a_b", { recursive: true });
    assert.equal(await fs.exists("/a_b"), false);
    assert.equal(await fs.exists("/a_b/file.txt"), false);
    assert.equal(await fs.readFile("/aXb/file.txt"), "two");
    await fs.rm("/aXb/file.txt");
    // The directory was made with mkdir, so it stays when its last file goes.
    assert.deepEqual(await fs.readdir("/aXb"), []);
    assert.deepEqual(await keysOf(objects, fileScopePrefix(scope)), ["aXb/"]);
  });

  it("lists one level with sizes and times, and the files under a prefix for glob and grep", async () => {
    const objects = new MemoryObjectStore();
    const fs = fsFor(memberScope(), objects);
    await fs.mkdir("/workspace/sub/deep", { recursive: true });
    await fs.mkdir("/workspace-other");
    await fs.writeFile("/workspace/b.txt", "bb");
    await fs.writeFile("/workspace/a.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    await fs.writeFile("/workspace/sub/deep/c.md", "ccc");
    await fs.writeFile("/workspace-other/d.txt", "d");
    const seeded = new Date("2026-01-02T03:04:05.000Z");
    await fs.utimes("/workspace/b.txt", seeded, seeded);

    const entries = await fs.listChildEntries("/workspace");
    assert.deepEqual(
      entries.map((entry) => [entry.name, entry.type, entry.size]),
      [["a.png", "file", 4], ["b.txt", "file", 2], ["sub", "directory", 0]],
    );
    assert.equal(entries[1]!.updatedAt!.toISOString(), seeded.toISOString());
    assert.equal(entries[2]!.updatedAt, null);
    assert.equal((await fs.stat("/workspace/b.txt")).mtime.toISOString(), seeded.toISOString());

    const under = await fs.listFilesUnder("workspace/");
    assert.deepEqual(under.map((row) => [row.path, row.size, row.contentType]), [
      ["workspace/a.png", 4, "image/png"],
      ["workspace/b.txt", 2, ""],
      ["workspace/sub/deep/c.md", 3, ""],
    ]);
    // Without the slash the prefix names a file or a directory, never a longer name that starts the same.
    assert.deepEqual((await fs.listFilesUnder("workspace")).map((row) => row.path), ["workspace/a.png", "workspace/b.txt", "workspace/sub/deep/c.md"]);
    assert.deepEqual((await fs.listFilesUnder("/workspace/b.txt")).map((row) => row.path), ["workspace/b.txt"]);
    assert.deepEqual((await fs.listFilesUnder("")).map((row) => row.path).at(-1), "workspace/sub/deep/c.md");
    assert.equal((await fs.listFilesUnder("")).length, 4);
  });
});

describe("copy and move", () => {
  it("copies a file or a whole directory, and never onto something", async () => {
    const fs = fsFor(memberScope(), new MemoryObjectStore());
    await fs.mkdir("/src/inner", { recursive: true });
    await fs.writeFile("/src/a.txt", "aaa");
    await fs.writeFile("/src/inner/b.txt", "bbb");
    await fs.chmod("/src/a.txt", 0o755);
    await assert.rejects(() => fs.cp("/src", "/copy"), /EISDIR/);
    await assert.rejects(() => fs.cp("/nope", "/copy"), /ENOENT/);
    await assert.rejects(() => fs.cp("/src/a.txt", "/missing/a.txt"), /ENOENT/);
    await fs.cp("/src", "/copy", { recursive: true });
    assert.equal(await fs.readFile("/copy/a.txt"), "aaa");
    assert.equal(await fs.readFile("/copy/inner/b.txt"), "bbb");
    assert.equal((await fs.stat("/copy/a.txt")).mode & 0o777, 0o755);
    assert.equal(await fs.readFile("/src/inner/b.txt"), "bbb");
    await assert.rejects(() => fs.cp("/src/a.txt", "/copy/a.txt"), /EEXIST/);
    await assert.rejects(() => fs.cp("/src", "/copy", { recursive: true }), /EEXIST/);
  });

  it("moves a file or a directory, into a directory when the target is one, and replaces only a file with a file", async () => {
    const fs = fsFor(memberScope(), new MemoryObjectStore());
    await fs.mkdir("/dir");
    await fs.writeFile("/dir/a.txt", "aaa");
    await fs.writeFile("/dir/a_b.txt", "under");
    await fs.mkdir("/dir2");
    await fs.writeFile("/dir2/keep.txt", "keep");
    await fs.mv("/dir", "/moved");
    assert.equal(await fs.readFile("/moved/a.txt"), "aaa");
    assert.equal(await fs.readFile("/moved/a_b.txt"), "under");
    assert.equal(await fs.exists("/dir"), false);
    assert.equal(await fs.readFile("/dir2/keep.txt"), "keep");

    await fs.mv("/moved/a.txt", "/dir2");
    assert.equal(await fs.readFile("/dir2/a.txt"), "aaa");
    await fs.writeFile("/replace.txt", "new");
    await fs.mv("/replace.txt", "/dir2/keep.txt");
    assert.equal(await fs.readFile("/dir2/keep.txt"), "new");
    assert.equal(await fs.exists("/replace.txt"), false);

    await fs.mkdir("/src");
    await fs.writeFile("/src/child.txt", "child");
    await fs.writeFile("/taken", "taken");
    await assert.rejects(() => fs.mv("/src", "/taken"), /EEXIST/);
    assert.equal(await fs.readFile("/src/child.txt"), "child");
    assert.equal(await fs.readFile("/taken"), "taken");
    await assert.rejects(() => fs.mv("/src", "/src/inside"), /EINVAL/);
    await assert.rejects(() => fs.mv("/nope", "/x"), /ENOENT/);
    await assert.rejects(() => fs.mv("/taken", "/missing/x"), /ENOENT/);
    await assert.rejects(() => fs.mv("/", "/x"), /EPERM/);
    await fs.mv("/taken", "/taken");
    assert.equal(await fs.readFile("/taken"), "taken");
  });

  it("moves between scopes of one organization, and moves nothing when a source changed on the way", async () => {
    const inner = new MemoryObjectStore();
    const { store, onCopy } = watched(inner);
    const organizationId = `org_${randomUUID()}`;
    const session = fsFor(memberScope(organizationId), store);
    // Room for the two four-byte files, not for the seven bytes another writer leaves in one of them.
    const org = fsFor({ kind: "org", organizationId }, store, { maxBytes: 100, quotaScope: 10, quotaOrg: 0, maxPaths: 100 });
    await session.mkdir("/workspace/report", { recursive: true });
    await session.writeFile("/workspace/report/a.txt", "aaaa");
    await session.writeFile("/workspace/report/b.txt", "bbbb");
    await org.mkdir("/workspace/shared", { recursive: true });

    // Another writer changes b.txt after the move listed it and before it is copied.
    onCopy(async (sourceKey) => {
      if (sourceKey.endsWith("/b.txt")) await inner.put(sourceKey, Buffer.from("changed"));
    });
    await assert.rejects(() => session.moveTo(org, "/workspace/report", "/workspace/shared/report"), /EAGAIN/);
    onCopy(null);
    assert.equal(await org.exists("/workspace/shared/report"), false);
    assert.equal(await session.readFile("/workspace/report/a.txt"), "aaaa");
    assert.equal(await session.readFile("/workspace/report/b.txt"), "changed");

    await assert.rejects(() => session.moveTo(org, "/workspace/report", "/workspace/shared/report"), /scope_quota_exceeded/);
    await session.writeFile("/workspace/report/b.txt", "bbbb");
    await session.moveTo(org, "/workspace/report", "/workspace/shared/report");
    assert.equal(await org.readFile("/workspace/shared/report/a.txt"), "aaaa");
    assert.equal(await org.readFile("/workspace/shared/report/b.txt"), "bbbb");
    assert.equal(await session.exists("/workspace/report"), false);

    const elsewhere = fsFor({ kind: "org", organizationId: `org_${randomUUID()}` }, store);
    await assert.rejects(() => org.moveTo(elsewhere, "/workspace/shared/report", "/x"), /mv_across_organizations/);
  });
});

describe("writes that depend on what was read", () => {
  it("writes only an unchanged file when asked to, and creates only an absent one", async () => {
    const objects = new MemoryObjectStore();
    const scope = memberScope();
    const fs = fsFor(scope, objects);
    const other = fsFor(scope, objects);
    assert.deepEqual(await fs.putBytes("/note.md", Buffer.from("v1"), { expected: { id: null, sha256: null } }), {
      status: "written",
      sha256: sha256Hex(Buffer.from("v1")),
      size: 2,
      contentType: "text/plain",
      etag: contentEtag(Buffer.from("v1")),
    });
    assert.deepEqual(await other.putBytes("/note.md", Buffer.from("again"), { expected: { id: null, sha256: null } }), { status: "stale" });

    const seen = await fs.describeFile("/note.md");
    assert.equal(seen!.kind, "file");
    assert.equal(seen!.sha256, sha256Hex(Buffer.from("v1")));
    assert.equal(seen!.size, 2);
    await other.writeFile("/note.md", "v2 from another turn");
    assert.deepEqual(await fs.putBytes("/note.md", Buffer.from("v3"), { expected: { id: seen!.id, sha256: seen!.sha256 } }), { status: "stale" });
    assert.equal(await fs.readFile("/note.md"), "v2 from another turn");
    const fresh = await fs.describeFile("/note.md");
    assert.equal((await fs.putBytes("/note.md", Buffer.from("v3"), { expected: { id: fresh!.id, sha256: fresh!.sha256 }, contentType: "text/markdown" })).status, "written");
    assert.equal((await fs.describeFile("/note.md"))!.contentType, "text/markdown");
    assert.equal(await fs.describeFile("/nope.md"), null);
    assert.equal((await fs.describeFile("/"))!.kind, "dir");
  });

  it("keeps both appends when two instances read the same bytes", async () => {
    const inner = new MemoryObjectStore();
    const scope = memberScope();
    const left = fsFor(scope, inner);
    await left.writeFile("/log.txt", "start\n");
    // The second writer appends between the first writer's read and its write.
    let interfered = false;
    const racing: ObjectStore = {
      ...watched(inner).store,
      put: async (key, bytes, options) => {
        if (!interfered && key.endsWith("/log.txt") && options?.ifMatch) {
          interfered = true;
          await fsFor(scope, inner).appendFile("/log.txt", "right\n");
        }
        return inner.put(key, bytes, options);
      },
    };
    await fsFor(scope, racing).appendFile("/log.txt", "left\n");
    assert.equal(await left.readFile("/log.txt"), "start\nright\nleft\n");
  });

  it("appends to the version another instance just wrote, not to the one this instance remembers", async () => {
    const objects = new MemoryObjectStore();
    const scope = memberScope();
    const here = fsFor(scope, objects);
    await here.writeFile("/log.txt", "start\n");
    // This instance now remembers the file as it is. Another instance changes it right away.
    await here.stat("/log.txt");
    await fsFor(scope, objects).appendFile("/log.txt", "other\n");
    await here.appendFile("/log.txt", "here\n");
    assert.equal(await here.readFile("/log.txt"), "start\nother\nhere\n");
    // The same for a write that must only replace the version the caller described.
    const seen = await here.describeFile("/log.txt");
    await fsFor(scope, objects).writeFile("/log.txt", "replaced\n");
    const fresh = await fsFor(scope, objects).describeFile("/log.txt");
    assert.deepEqual(await here.putBytes("/log.txt", Buffer.from("mine\n"), { expected: { id: seen!.id, sha256: seen!.sha256 } }), { status: "stale" });
    assert.equal((await here.putBytes("/log.txt", Buffer.from("mine\n"), { expected: { id: fresh!.id, sha256: fresh!.sha256 } })).status, "written");
    // And for a file this instance believed absent a moment ago.
    assert.equal(await here.exists("/new.txt"), false);
    await fsFor(scope, objects).writeFile("/new.txt", "theirs");
    assert.deepEqual(await here.putBytes("/new.txt", Buffer.from("mine"), { expected: { id: null, sha256: null } }), { status: "stale" });
    await here.appendFile("/new.txt", "+mine");
    assert.equal(await here.readFile("/new.txt"), "theirs+mine");
  });

  it("keeps a file's mode when it is written again, and sets it with chmod", async () => {
    const fs = fsFor(memberScope(), new MemoryObjectStore());
    await fs.writeFile("/run.sh", "#!/bin/sh\necho 1\n");
    assert.equal((await fs.stat("/run.sh")).mode & 0o777, 0o644);
    await fs.chmod("/run.sh", 0o755);
    await fs.writeFile("/run.sh", "#!/bin/sh\necho 2\n");
    assert.equal((await fs.stat("/run.sh")).mode & 0o777, 0o755);
    assert.equal(await fs.readFile("/run.sh"), "#!/bin/sh\necho 2\n");
    await fs.mkdir("/bin");
    await fs.chmod("/bin", 0o700);
    assert.equal((await fs.stat("/bin")).mode & 0o777, 0o700);
    await assert.rejects(() => fs.chmod("/nope", 0o755), /ENOENT/);
    await assert.rejects(() => fs.utimes("/nope", new Date(), new Date()), /ENOENT/);
  });
});

describe("reading", () => {
  it("fetches a file's bytes once and afterwards only asks whether it changed", async () => {
    clearObjectCache();
    const { store, calls } = watched(new MemoryObjectStore());
    const scope = memberScope();
    const writer = fsFor(scope, new MemoryObjectStore());
    void writer;
    const fs = fsFor(scope, store);
    await fs.writeFile("/big.txt", "x".repeat(5000));
    clearObjectCache();
    assert.equal((await fs.readFile("/big.txt")).length, 5000);
    assert.deepEqual([calls.get, calls.getUnlessMatch], [1, 0]);
    assert.equal((await fs.readFile("/big.txt")).length, 5000);
    assert.equal((await fs.readFileDigest("/big.txt")).sha256, sha256Hex(Buffer.from("x".repeat(5000))));
    assert.deepEqual([calls.get, calls.getUnlessMatch], [1, 2]);
    // Another instance changes the file: the next read gets the new bytes.
    await fsFor(scope, store).writeFile("/big.txt", "changed");
    assert.equal(await fs.readFile("/big.txt"), "changed");
    assert.equal(await fs.readFile("/big.txt", "base64"), Buffer.from("changed").toString("base64"));
    await assert.rejects(() => fs.readFile("/nope.txt"), /ENOENT/);
    await assert.rejects(() => fs.readFile("/nope/inner.txt"), /ENOTDIR/);
  });

  it("reads an object that carries no metadata, as a mount would have written it", async () => {
    const objects = new MemoryObjectStore();
    const scope = memberScope();
    await objects.put(`${fileScopePrefix(scope)}workspace/from-sandbox.csv`, Buffer.from("a,b\n1,2\n"));
    const fs = fsFor(scope, objects);
    const node = await fs.describeFile("/workspace/from-sandbox.csv");
    assert.equal(node!.sha256, sha256Hex(Buffer.from("a,b\n1,2\n")));
    assert.equal((await fs.stat("/workspace/from-sandbox.csv")).mode & 0o777, 0o644);
    const read = await fs.readFileDigest("/workspace/from-sandbox.csv");
    assert.equal(Buffer.from(read.bytes).toString(), "a,b\n1,2\n");
    assert.equal(read.sha256, sha256Hex(Buffer.from("a,b\n1,2\n")));
    // The type is whatever the writer gave the object; a mount gives none.
    assert.equal(read.contentType, "application/octet-stream");
    await fs.appendFile("/workspace/from-sandbox.csv", "3,4\n");
    assert.equal(await fs.readFile("/workspace/from-sandbox.csv"), "a,b\n1,2\n3,4\n");
  });
});

describe("an s3fs mount of the same prefix", () => {
  it("sees at once what the mount wrote and removed once told to forget what it remembers", async () => {
    const objects = new MemoryObjectStore();
    const scope = memberScope();
    const fs = fsFor(scope, objects);
    const mount = fsFor(scope, objects);
    await fs.mkdir("/workspace/outputs", { recursive: true });
    await fs.writeFile("/workspace/outputs/old.txt", "old");
    assert.equal(await fs.exists("/workspace/outputs/report.pdf"), false);
    await mount.writeFile("/workspace/outputs/report.pdf", "%PDF");
    await mount.rm("/workspace/outputs/old.txt");
    await mount.mkdir("/workspace/outputs/clips");
    // Within five seconds this instance would still say the new file is absent.
    assert.equal(await fs.exists("/workspace/outputs/report.pdf"), false);
    fs.forgetCached();
    assert.equal(await fs.exists("/workspace/outputs/report.pdf"), true);
    assert.equal(await fs.exists("/workspace/outputs/old.txt"), false);
    assert.equal((await fs.stat("/workspace/outputs/clips")).isDirectory, true);
  });

  it("reads what s3fs writes: a mode with the file type in it, and times in seconds", async () => {
    const objects = new MemoryObjectStore();
    const scope = memberScope();
    const prefix = fileScopePrefix(scope);
    // What s3fs stores for `mkdir -p workspace/out` and a 0644 file written into it at 2026-01-02T03:04:05.25Z.
    const owner = { uid: "1000", gid: "1000" };
    for (const dir of ["workspace/", "workspace/out/"]) {
      await objects.put(`${prefix}${dir}`, new Uint8Array(), { contentType: "application/x-directory", metadata: { ...owner, mode: "16877", mtime: "1767323045" } });
    }
    const at = "1767323045.250000000";
    await objects.put(`${prefix}workspace/out/clip.mp4`, Buffer.from("video"), {
      contentType: "video/mp4",
      metadata: { ...owner, mode: "33188", mtime: at, ctime: at, atime: at },
    });
    const fs = fsFor(scope, objects);
    const file = await fs.stat("/workspace/out/clip.mp4");
    assert.equal(file.mode & 0o777, 0o644);
    assert.equal(file.mtime.toISOString(), "2026-01-02T03:04:05.250Z");
    const dir = await fs.stat("/workspace/out");
    assert.equal(dir.isDirectory, true);
    assert.equal(dir.mode & 0o777, 0o755);
    assert.equal((await fs.describeFile("/workspace/out/clip.mp4"))!.mtime!.toISOString(), "2026-01-02T03:04:05.250Z");
  });

  it("stores a time set with utimes as s3fs does, and reads it back", async () => {
    const objects = new MemoryObjectStore();
    const scope = memberScope();
    const fs = fsFor(scope, objects);
    await fs.writeFile("/a.txt", "a");
    const key = `${fileScopePrefix(scope)}a.txt`;
    for (const [iso, stored] of [
      ["2026-01-02T03:04:05.000Z", "1767323045"],
      ["2026-01-02T03:04:05.250Z", "1767323045.250000000"],
      // Before the epoch the seconds are negative and the nanoseconds are not, as in a timespec.
      ["1969-12-31T23:59:58.500Z", "-2.500000000"],
    ] as const) {
      await fs.utimes("/a.txt", new Date(iso), new Date(iso));
      assert.equal((await objects.head(key))!.metadata.mtime, stored);
      assert.equal((await fs.stat("/a.txt")).mtime.toISOString(), iso);
    }
    // s3fs writes UTIME_OMIT for a time it was told to leave alone: the time of the last write stands.
    await objects.copy(key, key, { replace: { contentType: "text/plain", metadata: { mode: "420", mtime: "UTIME_OMIT" } } });
    assert.equal((await fsFor(scope, objects).stat("/a.txt")).mtime.getTime(), (await objects.head(key))!.mtime.getTime());
  });

  it("takes a file's digest from its bytes, not from a digest the metadata carried over", async () => {
    const objects = new MemoryObjectStore();
    const scope = memberScope();
    const fs = fsFor(scope, objects);
    await fs.mkdir("/workspace");
    await fs.writeFile("/workspace/notes.md", "first");
    assert.equal((await fs.describeFile("/workspace/notes.md"))!.sha256, sha256Hex(Buffer.from("first")));
    // s3fs replaces the bytes and sends back the metadata it found, here a digest of the first version.
    const key = `${fileScopePrefix(scope)}workspace/notes.md`;
    const head = (await objects.head(key))!;
    await objects.put(key, Buffer.from("second"), {
      contentType: head.contentType,
      metadata: { ...head.metadata, sha256: sha256Hex(Buffer.from("first")), mtime: "1767323045" },
    });
    const node = await fs.describeFile("/workspace/notes.md");
    assert.equal(node!.sha256, sha256Hex(Buffer.from("second")));
    assert.equal(node!.size, 6);
    assert.equal(node!.id, (await objects.head(key))!.etag);
    assert.equal((await fs.readFileDigest("/workspace/notes.md")).sha256, sha256Hex(Buffer.from("second")));
  });
});

describe("bounded reads across cold, cached, 304, and listed reads", () => {
  it("enforces maxBytes on cold read, cache hit, 304 unchanged, and readListedFile with ifMatch", async () => {
    clearObjectCache();
    const inner = new MemoryObjectStore();
    const observedIfMatch: Array<string | undefined> = [];
    const observedMaxBytes: Array<number | undefined> = [];
    const objects: ObjectStore = {
      ...inner,
      openStream: (key, signal, options) => inner.openStream(key, signal, options),
      get: (key, signal, ifMatch, maxBytes) => {
        observedIfMatch.push(ifMatch);
        observedMaxBytes.push(maxBytes);
        return inner.get(key, signal, ifMatch, maxBytes);
      },
      getUnlessMatch: (key, etag, maxBytes) => {
        observedMaxBytes.push(maxBytes);
        return inner.getUnlessMatch(key, etag, maxBytes);
      },
      head: (key) => inner.head(key),
      put: (key, bytes, options) => inner.put(key, bytes, options),
      delete: (key) => inner.delete(key),
      deleteMany: (keys) => inner.deleteMany(keys),
      copy: (sourceKey, targetKey, options) => inner.copy(sourceKey, targetKey, options),
      list: (prefix, options) => inner.list(prefix, options),
      listDirectory: (prefix) => inner.listDirectory(prefix),
      listDirectoryPage: (...args) => inner.listDirectoryPage(...args),
    };
    const scope = memberScope();
    const prefix = fileScopePrefix(scope);
    const bigBytes = Buffer.alloc(128, 0x41);
    await inner.put(`${prefix}workspace/`, new Uint8Array(), { contentType: "application/x-directory", metadata: { mode: "16877" } });
    const put = await inner.put(`${prefix}workspace/big.bin`, bigBytes);
    assert.equal(put.status, "written");

    const strictLimits: FileLimits = { maxBytes: 64, quotaScope: 10_000, quotaOrg: 10_000, maxPaths: 100 };
    const generousLimits: FileLimits = { maxBytes: 256, quotaScope: 10_000, quotaOrg: 10_000, maxPaths: 100 };
    const strictFs = fsFor(scope, objects, strictLimits);
    const generousFs = fsFor(scope, objects, generousLimits);

    // 1. Cold read exceeds strict maxBytes.
    await assert.rejects(() => strictFs.readFileBuffer("/workspace/big.bin"), /file_too_large/);
    assert.equal(observedMaxBytes.at(-1), 64);

    // 2. Warm the process cache via generousFs, then strictFs must still reject on both 304 (#load) and cache hit (readListedFile).
    assert.equal((await generousFs.readFileBuffer("/workspace/big.bin")).byteLength, 128);
    await assert.rejects(() => strictFs.readFileBuffer("/workspace/big.bin"), /file_too_large/);
    await assert.rejects(() => strictFs.readListedFile("/workspace/big.bin", put.etag), /file_too_large/);
    await assert.rejects(() => readListedObject(objects, `${prefix}workspace/big.bin`, put.etag, undefined, 64), ObjectTooLargeError);

    // 3. Cold readListedFile passes ifMatch and skips a replaced version without buffering it.
    clearObjectCache();
    observedIfMatch.length = 0;
    const replacement = await inner.put(`${prefix}workspace/big.bin`, Buffer.alloc(32, 0x42));
    assert.equal(replacement.status, "written");
    assert.equal(await strictFs.readListedFile("/workspace/big.bin", put.etag), null);
    assert.equal(observedIfMatch.at(-1), put.etag);

    // 4. After replacement shrinks within strict maxBytes, strictFs succeeds with the new etag.
    const shrunk = await strictFs.readListedFile("/workspace/big.bin", replacement.etag);
    assert.equal(shrunk?.byteLength, 32);
  });
});
