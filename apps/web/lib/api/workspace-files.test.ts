import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { db, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import type { WorkspaceListing as SharedListing } from "@waka/protocol/api";
import { and, eq } from "drizzle-orm";

import { GET } from "../../app/api/orgs/[orgId]/workspace-files/route";
import { GET as download } from "../../app/api/orgs/[orgId]/workspace-files/download/route";
import { setSessionResolverForTests } from "../auth/session-user";
import { workspaceBlobStore } from "./blob-runtime";
import type { WorkspaceListing } from "./workspace-files";

/** The native client reads the same answer: this stops compiling when the two are no longer alike. */
type Same<One, Other> = [One] extends [Other] ? [Other] extends [One] ? true : false : false;
true satisfies Same<WorkspaceListing, SharedListing>;

test("file browsing enforces membership, session ownership, allowlisted paths and attachment headers", async t => {
  const org = await makeTestOrg(), other = await makeTestOrg();
  const member = await makeTestUser(), admin = await makeTestUser();
  await makeTestMember(org, member);
  await makeTestMember(org, admin);
  await db.update(tables.member).set({ role: "admin" }).where(and(eq(tables.member.organizationId, org), eq(tables.member.userId, admin)));
  const dir = await mkdtemp(join(tmpdir(), "waka-files-"));
  t.mock.property(process, "env", { ...process.env, VERCEL: "", S3_BUCKET_NAME: "", WAKA_S3_BUCKET_NAME: "", WAKA_LOCAL_BLOB_DIR: dir });
  t.after(async () => { setSessionResolverForTests(); await dropTestOrgs([org, other]); await dropTestUsers([member, admin]); await rm(dir, { recursive: true, force: true }); });
  const store = workspaceBlobStore().objects();
  const name = "报价 #1 & résumé %.html";
  await store.put(`${org}/team/workspace/outputs/${name}`, Buffer.from("<script>alert(1)</script>"));
  await store.put(`${org}/member/${member}/workspace/outputs/private.png`, Buffer.from("private bytes"));
  await store.put(`${org}/member/${admin}/workspace/outputs/admin.txt`, Buffer.from("admin bytes"));
  for (const hidden of ["skills/secret.md", "profile/context.md", "memory/secret.md", "workspace/drafts/connectors/result.json", "workspace/cache/secret", "workspace/outputs/.hidden", "workspace/outputs/bad\nname", "workspace/outputs/bad\\name"]) {
    await store.put(`${org}/team/${hidden}`, Buffer.from("hidden"));
  }
  const call = (path = "workspace", space = "team", get = GET, extra: Record<string, string> = {}, team = org) => get(new Request(`http://localhost/api/orgs/${team}/workspace-files?${new URLSearchParams({ space, path, ...extra })}`), { params: Promise.resolve({ orgId: team }) });
  setSessionResolverForTests(async () => member);
  assert.deepEqual((await (await call()).json()).entries.map((entry: { name: string }) => entry.name), ["inbox", "outputs"]);
  const listed = await (await call("workspace/outputs")).json();
  assert.deepEqual(listed.entries.map((entry: { name: string }) => entry.name), [name]);
  assert.equal(listed.entries[0].size, 25);
  assert.ok(Date.parse(listed.entries[0].updatedAt));
  const received = await call(`workspace/outputs/${name}`, "team", download);
  assert.equal(received.status, 200);
  assert.equal(await received.text(), "<script>alert(1)</script>");
  assert.equal(received.headers.get("cache-control"), "private, no-store");
  assert.equal(received.headers.get("x-content-type-options"), "nosniff");
  assert.equal(received.headers.get("content-type"), "application/octet-stream");
  assert.match(received.headers.get("content-disposition")!, /^attachment; filename\*=UTF-8''/);
  const image = await call("workspace/outputs/private.png", "personal", download);
  assert.equal(await image.text(), "private bytes");
  assert.equal(image.headers.get("content-type"), "application/octet-stream");
  assert.match(image.headers.get("content-disposition")!, /^attachment;/);
  setSessionResolverForTests(async () => admin);
  assert.deepEqual((await (await call("workspace/outputs", "personal")).json()).entries.map((entry: { name: string }) => entry.name), ["admin.txt"]);
  assert.equal((await call("workspace/outputs/private.png", "personal", download)).status, 404);
  assert.equal((await call("workspace/outputs/private.png", "personal", download, { userId: member })).status, 404);
  assert.equal((await call("workspace/outputs", "personal", GET, { userId: member })).status, 404);
  for (const path of ["../workspace/outputs", "workspace/outputs/..", "workspace//outputs", "workspace/outputs/", "workspace/outputs/./x", "workspace/outputs/a\\b", "workspace/outputs/a\u0000b", "workspace/outputs/a\u202eb", "workspace/outputs/.hidden", "workspace/drafts/connectors/result.json", "skills/secret.md", "profile/context.md", "memory/secret.md", "workspace/cache/secret", `member/${member}/workspace/outputs/private.png`, "workspace/outputs-other/a"]) {
    for (const get of [GET, download]) {
      const response = await call(path, "team", get);
      assert.equal(response.status, 404, path);
      assert.deepEqual(await response.json(), { error: "not_found" });
    }
  }
  assert.equal((await call("workspace/outputs", "team", GET, {}, other)).status, 404);
  assert.equal((await call(`workspace/outputs/${name}`, "team", download, {}, other)).status, 404);
  assert.equal((await call("workspace/outputs", "personal", GET, {}, other)).status, 404);
  assert.equal((await call("workspace/outputs/admin.txt", "personal", download, {}, other)).status, 404);
  assert.equal((await call("workspace/outputs/missing", "team", download)).status, 404);
  await db.delete(tables.member).where(and(eq(tables.member.organizationId, org), eq(tables.member.userId, admin)));
  assert.equal((await call()).status, 404);
  assert.equal((await call(`workspace/outputs/${name}`, "team", download)).status, 404);
  setSessionResolverForTests(async () => member);
  t.mock.property(process.env, "WAKA_LOCAL_BLOB_DIR", "");
  assert.deepEqual(await (await call()).json(), { available: false, entries: [], next: null });
  assert.equal((await call(`workspace/outputs/${name}`, "team", download)).status, 404);
  setSessionResolverForTests(async () => null);
  for (const space of ["team", "personal"]) {
    assert.equal((await call("workspace", space)).status, 401);
    assert.equal((await call("workspace/outputs/private.png", space, download)).status, 401);
  }
});

test("file pages are bounded, folders precede files across pages, and cursors cannot change scope", async t => {
  const org = await makeTestOrg(), user = await makeTestUser();
  await makeTestMember(org, user);
  const dir = await mkdtemp(join(tmpdir(), "waka-files-paging-"));
  t.mock.property(process, "env", { ...process.env, BETTER_AUTH_SECRET: "workspace-files-test-secret", VERCEL: "", S3_BUCKET_NAME: "", WAKA_S3_BUCKET_NAME: "", WAKA_LOCAL_BLOB_DIR: dir });
  t.after(async () => { setSessionResolverForTests(); await dropTestOrgs([org]); await dropTestUsers([user]); await rm(dir, { recursive: true, force: true }); });
  setSessionResolverForTests(async () => user);
  const store = workspaceBlobStore().objects();
  for (let index = 0; index < 410; index++) await store.put(`${org}/team/workspace/outputs/.hidden-${String(index).padStart(3, "0")}`, Buffer.from("hidden"));
  for (let index = 0; index < 230; index++) await store.put(`${org}/team/workspace/outputs/${String(index).padStart(3, "0")}.txt`, Buffer.from("file"));
  await store.put(`${org}/team/workspace/outputs/z folder/child.txt`, Buffer.from("child"));
  const list = (cursor?: string, space = "team") => GET(new Request(`http://localhost/?${new URLSearchParams({ space, path: "workspace/outputs", ...(cursor && { cursor }) })}`), { params: Promise.resolve({ orgId: org }) });
  const found: WorkspaceListing["entries"] = [];
  let cursor: string | undefined;
  let count = 0;
  do {
    const page: WorkspaceListing = await (await list(cursor)).json();
    assert.ok(page.entries.length < 200);
    found.push(...page.entries);
    cursor = page.next ?? undefined;
    if (cursor) {
      assert.doesNotMatch(Buffer.from(cursor, "base64url").toString(), /hidden|workspace|outputs/);
      assert.equal((await list(cursor, "personal")).status, 404);
    }
    assert.ok(++count < 15);
  } while (cursor);
  assert.equal(found.length, 231);
  assert.deepEqual(found[0], { name: "z folder", kind: "directory", size: null, updatedAt: null });
  assert.deepEqual(found.slice(1).map(entry => entry.name), Array.from({ length: 230 }, (_, i) => `${String(i).padStart(3, "0")}.txt`));
  assert.equal((await list("malformed")).status, 404);
});

test("uploads and sent files are listed by name, without the folders named after their hash", async t => {
  const org = await makeTestOrg(), user = await makeTestUser();
  await makeTestMember(org, user);
  const dir = await mkdtemp(join(tmpdir(), "waka-files-hashed-"));
  t.mock.property(process, "env", { ...process.env, BETTER_AUTH_SECRET: "workspace-files-test-secret", VERCEL: "", S3_BUCKET_NAME: "", WAKA_S3_BUCKET_NAME: "", WAKA_LOCAL_BLOB_DIR: dir });
  t.after(async () => { setSessionResolverForTests(); await dropTestOrgs([org]); await dropTestUsers([user]); await rm(dir, { recursive: true, force: true }); });
  setSessionResolverForTests(async () => user);
  const store = workspaceBlobStore().objects(), root = `${org}/member/${user}/workspace/`;
  const call = (path: string, get = GET, cursor?: string) => get(new Request(`http://localhost/?${new URLSearchParams({ space: "personal", path, ...(cursor && { cursor }) })}`), { params: Promise.resolve({ orgId: org }) });
  const pages = async (path: string) => {
    const all: WorkspaceListing["entries"][] = [];
    let cursor: string | undefined;
    do {
      const page: WorkspaceListing = await (await call(path, GET, cursor)).json();
      assert.ok(page.entries.length < 200);
      all.push(page.entries);
      cursor = page.next ?? undefined;
      assert.ok(all.length < 10);
    } while (cursor);
    return all;
  };
  // The layouts of chat-upload.ts and whatsapp-files.ts, and of shareChatFile.
  const upload = (index: number) => index.toString(16).padStart(24, "0");
  for (let index = 0; index < 100; index++) await store.put(`${root}inbox/${upload(index)}/scan.pdf`, Buffer.from(`scan ${index}`));
  const exact = await pages("workspace/inbox");
  assert.deepEqual(exact.map(page => page.length), [100], "a full last page offers no empty one");
  assert.deepEqual(exact[0][7], { name: "scan.pdf", path: `${upload(7)}/scan.pdf`, kind: "file", size: 6, updatedAt: exact[0][7].updatedAt });
  const received = await call(`workspace/inbox/${exact[0][7].path}`, download);
  assert.equal(await received.text(), "scan 7");
  assert.match(received.headers.get("content-disposition")!, /scan\.pdf$/);

  await store.put(`${root}inbox/plain.txt`, Buffer.from("plain"));
  for (let index = 0; index < 150; index++) await store.put(`${root}inbox/Contracts/${index}.txt`, Buffer.from("contract"));
  for (let index = 0; index < 120; index++) await store.put(`${root}inbox/${upload(200 + index)}/.hidden`, Buffer.from("hidden"));
  await store.put(`${root}inbox/.internal/secret`, Buffer.from("hidden"));
  const mixed = (await pages("workspace/inbox")).flat();
  assert.equal(mixed.length, 102);
  assert.deepEqual(mixed.filter(entry => entry.name !== "scan.pdf").map(({ name, kind }) => [name, kind]).sort(), [["Contracts", "directory"], ["plain.txt", "file"]]);
  assert.equal((await pages("workspace/inbox/Contracts")).flat().length, 150);

  await store.put(`${root}outputs/shared/${"a".repeat(64)}/报价.xlsx`, Buffer.from("sent"));
  await store.put(`${root}outputs/summary.txt`, Buffer.from("summary"));
  assert.deepEqual((await pages("workspace/outputs")).map(page => page.map(entry => entry.name)), [["shared", "summary.txt"]], "folders and files share a page");
  const [[sent]] = await pages("workspace/outputs/shared");
  assert.equal(sent.name, "报价.xlsx");
  assert.equal(await (await call(`workspace/outputs/shared/${sent.path}`, download)).text(), "sent");
});
