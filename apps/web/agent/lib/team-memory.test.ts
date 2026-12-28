import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryBlobStore } from "@waka/db/testing";
import { fileMemory, inMemory } from "eve/memory/file";
import type { ToolContext } from "eve/tools";

import { memoryBackend, readMemoryTopics } from "./memory-store";
import { memoryEntries, searchEntries, topicName } from "./team-memory";

const encode = (value: string) => Buffer.from(value).toString("base64url");

test("topic names fold case, width and spaces in any script and never form a path", () => {
  assert.equal(topicName("  Release  Calendar "), "release-calendar");
  assert.equal(topicName("ＧｉｔＨｕｂ"), "github");
  assert.equal(topicName("客户 Acme"), "客户-acme");
  assert.equal(topicName("v2.1_notes"), "v2.1_notes");
  for (const name of ["", "  ", "-x", "x-", ".hidden", "a/b", "../team", "a\0b", "x".repeat(65)]) {
    assert.throws(() => topicName(name), TypeError, JSON.stringify(name));
  }
});

test("the topic parser reads exactly what Eve's file memory writes, including removals", async () => {
  const backend = inMemory();
  const ctx = { memory: { slot: "organization", scope: { key: "k", namespace: "n", value: ["o"] } } } as never;
  const tools = (await fileMemory({ backend }).tools!(ctx))!;
  const options = { abortSignal: new AbortController().signal } as ToolContext;
  const read = async () => memoryEntries((await backend.read({ key: "k", signal: options.abortSignal }))!.content);
  for (const text of ["First   fact", "第二条：每周四发布", "Third: a/b <c> \"d\" 0: e"]) await tools.save_memory!.execute({ text }, options);
  await tools.remove_memory!.execute({ index: 1 }, options);
  assert.deepEqual(await read(), [{ index: 0, text: "First fact" }, { index: 2, text: "Third: a/b <c> \"d\" 0: e" }]);
  for (const index of [0, 2]) await tools.remove_memory!.execute({ index }, options);
  assert.deepEqual(await read(), []);
  assert.throws(() => memoryEntries("0: an entry without the header\n"), TypeError);
  assert.throws(() => memoryEntries("<!-- eve-memory-file-v1 lastAllocatedIndex=0 -->\nnot an entry\n"), TypeError);
});

test("search ranks entries by matched words across pinned and topic entries, Chinese included", () => {
  const documents = [
    { topic: null, entries: [{ index: 0, text: "Our shared release name is Tern." }] },
    { topic: "github", entries: [{ index: 0, text: "The website code is in the storefront repository." }, { index: 1, text: "The app code is in the mobile repository." }] },
    { topic: "release-calendar", entries: [{ index: 3, text: "下次发布在周四，周三下午冻结代码。" }, { index: 4, text: "The spring release is on 12 March." }] },
  ];
  // A topic's name counts as part of its entries.
  assert.deepEqual(searchEntries("GitHub storefront", documents), { matches: [
    { topic: "github", index: 0, text: "The website code is in the storefront repository." },
    { topic: "github", index: 1, text: "The app code is in the mobile repository." },
  ] });
  assert.deepEqual(searchEntries("发布日期", documents).matches, [{ topic: "release-calendar", index: 3, text: "下次发布在周四，周三下午冻结代码。" }]);
  // Ties keep document order: pinned first, then topics.
  assert.deepEqual(searchEntries("release name", documents).matches.map(match => "pinned" in match ? "pinned" : `${match.topic}#${match.index}`),
    ["pinned", "release-calendar#3", "release-calendar#4"]);
  const many = [{ topic: "suppliers", entries: Array.from({ length: 25 }, (_, index) => ({ index, text: `Supplier note ${index}` })) }];
  const result = searchEntries("suppliers", many);
  assert.equal(result.matches.length, 20);
  assert.equal(result.truncated, true);
  assert.throws(() => searchEntries("?!", documents), TypeError);
});

test("topic documents sit under their slot document's path, so one prefix holds every topic", async () => {
  const objects = new MemoryBlobStore().objects();
  const signal = new AbortController().signal;
  const key = "same-eve-key";
  await memoryBackend(() => objects).write({ key, signal, content: "pinned", expectedVersion: null });
  for (const topic of ["release-calendar", "github"]) {
    await memoryBackend(() => objects, undefined, undefined, topic).write({ key, signal, content: `about ${topic}`, expectedVersion: null });
  }
  await memoryBackend(() => objects).write({ key: "another-scope", signal, content: "other", expectedVersion: null });
  await memoryBackend(() => objects, undefined, undefined, "github").write({ key: "another-scope", signal, content: "other topic", expectedVersion: null });
  const document = "_eve-memory/v1/" + encode(JSON.stringify(["local"])) + "/" + encode(key);
  const keys = [];
  for await (const item of objects.list(document)) keys.push(item.key);
  assert.deepEqual(keys.sort(), [`${document}.md`, `${document}/${encode("github")}.md`, `${document}/${encode("release-calendar")}.md`]);
  assert.deepEqual(await readMemoryTopics(key, signal, "organization", () => objects), [
    { topic: "github", content: "about github" },
    { topic: "release-calendar", content: "about release-calendar" },
  ]);
  assert.equal((await memoryBackend(() => objects, undefined, undefined, "github").read({ key, signal }))?.content, "about github");
  assert.deepEqual(await readMemoryTopics("no-topics-yet", signal, "organization", () => objects), []);
});
