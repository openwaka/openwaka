import assert from "node:assert/strict";
import { test } from "node:test";
import type { TelegramChatType } from "eve/channels/telegram";
import type { CallRequestedData, ContentDeltaData } from "eve/events";

import {
  clearTelegramProgress, handleTelegramCallProgress, handleTelegramCallRequested, handleTelegramContentCompleted,
  handleTelegramContentDelta, handleTelegramTurnStarted, isScheduledTelegramTurn, resetTelegramProgressForInteraction,
  type TelegramProgressState,
} from "./telegram-progress";

function fixture(chatType: TelegramChatType = "private", messageThreadId?: number) {
  const drafts: Array<{ [key: string]: unknown }> = [];
  const actions: string[] = [];
  const state: { telegramProgress?: TelegramProgressState } = {};
  const ctx: Parameters<typeof handleTelegramTurnStarted>[0] = {
    state, isLinked: async () => true, auth: { attributes: {} },
    telegram: {
      chatId: "42", chatType, messageThreadId,
      async startTyping(action = "typing") { actions.push(action); },
      async request(method, body) {
        assert.equal(method, "sendMessageDraft");
        assert.ok(body);
        drafts.push(body);
        return { ok: true, status: 200, body: { ok: true, result: true } };
      },
    },
  };
  const calls = new Map<string, Parameters<typeof handleTelegramCallProgress>[1]["call"]>();
  function requested(name: string, overrides?: Partial<CallRequestedData>) {
    const data: CallRequestedData = {
      callId: "call-" + name, owner: { runId: "run" }, capability: { kind: "tool", name }, ...overrides,
    };
    calls.set(data.callId, {
      ...data.capability, input: data.input, parentCallId: "callId" in data.owner ? data.owner.callId : undefined,
    });
    return handleTelegramCallRequested({ data }, ctx);
  }
  function progress(name: string, label: string) {
    return handleTelegramCallProgress({ data: { callId: "call-" + name, label, output: "private output" } }, { ...ctx, call: calls.get("call-" + name) });
  }
  function delta(partId: string, delta: string, kind?: ContentDeltaData["kind"]) {
    return handleTelegramContentDelta({ data: { partId, delta, kind } }, ctx);
  }
  function completed(phase: string, value: string, kind = "text") {
    return handleTelegramContentCompleted({ data: { partId: "part", kind, phase, value } }, ctx);
  }
  return { ctx, state, drafts, actions, requested, progress, delta, completed };
}

test("one private draft follows tools and text, then retires before the final post", async (t) => {
  let now = 10_000;
  t.mock.method(Date, "now", () => now);
  const { ctx, state, drafts, actions, requested, progress, delta, completed } = fixture("private", 7);
  await handleTelegramTurnStarted(ctx, "en");
  const id = state.telegramProgress?.draftId;
  assert.ok(id && Number.isInteger(id) && id <= 2147483647 && id > 0);
  assert.deepEqual(drafts, [{ chat_id: "42", draft_id: id, message_thread_id: 7, text: "Thinking…" }]);
  await requested("web_search", { input: { query: "private query" } });
  await requested("bash", { capability: { name: "bash", kind: "tool", label: "Run echo private" }, input: { command: "echo private" } });
  await requested("send_file");
  await progress("send_file", "Uploading the report");
  assert.deepEqual(drafts.map(d => d.text), ["Thinking…", "Searching the web…", "Running a command…", "Sending a file…"]);
  assert.deepEqual(actions, ["typing", "upload_document"]);
  now += 500;
  await progress("send_file", "Uploading the report");
  assert.equal(drafts.at(-1)?.text, "Uploading the report");
  now += 3500;
  await progress("send_file", "Uploading the report");
  assert.deepEqual(actions, ["typing", "upload_document", "upload_document"]);
  assert.equal(drafts.length, 5);
  await delta("reason", "private reasoning", "reasoning");
  await delta("reason", "omitted kind");
  await delta("file", "file", "file");
  await delta("result", "result", "result");
  assert.equal(state.telegramProgress?.streamPartId, undefined);
  await delta("answer", "Here", "text");
  await delta("reason", "interleaved private text");
  await delta("answer", " is");
  assert.equal(drafts.at(-1)?.text, "Here");
  now += 500;
  await delta("answer", " the report.");
  assert.equal(drafts.at(-1)?.text, "Here is the report.");
  assert.equal(drafts.length, 7);
  assert.ok(drafts.every(d => d.draft_id === id && d.message_thread_id === 7));
  await completed("reply", "Here is the report.");
  assert.deepEqual(state, {});
  await delta("late", "Late chunk", "text");
  assert.equal(drafts.length, 7);
});

test("an interrupted reply keeps its draft for the replacement text", async () => {
  const { ctx, state, drafts, delta, completed } = fixture();
  await handleTelegramTurnStarted(ctx, "en");
  await delta("part", "Incomplete", "text");
  await handleTelegramContentCompleted({
    data: { partId: "part", kind: "text", phase: "reply", value: "Incomplete", interrupted: true },
  }, ctx);
  await delta("part", "Revised", "text");
  assert.equal(drafts.at(-1)?.text, "Revised");
  assert.equal(drafts.at(-1)?.draft_id, drafts[0].draft_id);
  await completed("reply", "Revised");
  assert.deepEqual(state, {});
});

test("narration retains one status line for the next tool and resets the text part", async () => {
  const { ctx, state, drafts, requested, delta, completed } = fixture();
  await handleTelegramTurnStarted(ctx, "en");
  await delta("first", "Looking", "text");
  await completed("narration", " \r\n Looking up the totals. \r\nMore detail");
  assert.equal(state.telegramProgress?.narration, "Looking up the totals.");
  assert.equal(state.telegramProgress?.streamText, undefined);
  assert.equal(state.telegramProgress?.streamPartId, undefined);
  await delta("first", "late");
  await requested("web_search");
  assert.deepEqual(drafts.map(d => d.text), ["Thinking…", "Looking", "Looking up the totals."]);
  assert.equal(state.telegramProgress?.narration, undefined);
  await requested("read_file", { capability: { kind: "tool", name: "read_file", label: "Checking the totals" } });
  await delta("second", "Done.", "text");
  assert.deepEqual(drafts.slice(-2).map(d => d.text), ["Checking the totals", "Done."]);
  assert.ok(drafts.every(d => !("message_thread_id" in d)));
});

test("hidden, control and nested calls, their progress and reasoning completions are silent", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const { ctx, drafts, actions, state, requested, progress, completed } = fixture();
  await handleTelegramTurnStarted(ctx, "en");
  now += 5000;
  await requested("hidden", { capability: { name: "hidden", kind: "tool", hidden: true } });
  await requested("control", { capability: { name: "control", kind: "control" } });
  await requested("nested", { owner: { callId: "parent" } });
  for (const name of ["hidden", "control", "nested"]) await progress(name, "Hidden step");
  await completed("narration", "Hidden reasoning", "reasoning");
  await completed("reply", "Hidden reasoning", "reasoning");
  assert.ok(state.telegramProgress);
  assert.equal(drafts.length, 1);
  assert.deepEqual(actions, ["typing"]);
});

for (const chatType of ["group", "supergroup"] as const) {
  test(chatType + " refreshes chat actions without sending drafts", async (t) => {
    let now = 0;
    t.mock.method(Date, "now", () => now);
    const { ctx, drafts, actions, requested, progress, delta, completed } = fixture(chatType);
    await handleTelegramTurnStarted(ctx, "en");
    now += 4000;
    await requested("web_fetch");
    now += 4000;
    await progress("web_fetch", "Still reading");
    await requested("send_file");
    await delta("answer", "Some text", "text");
    await completed("narration", "Preparing the report");
    await completed("reply", "Complete");
    assert.deepEqual(drafts, []);
    assert.deepEqual(actions.slice(0, 4), ["typing", "typing", "typing", "upload_document"]);
  });
}

for (const failure of ["reject", "http", "api"] as const) {
  test("a draft " + failure + " failure disables drafts for this turn only", async () => {
    const { ctx, state, drafts, actions, requested, progress, delta, completed } = fixture();
    const request = ctx.telegram.request;
    let attempts = 0;
    ctx.telegram.request = async () => {
      attempts++;
      if (failure === "reject") throw new Error("unavailable");
      return { ok: failure !== "http", status: failure === "http" ? 429 : 200, body: { ok: false } };
    };
    await handleTelegramTurnStarted(ctx, "en");
    assert.equal(state.telegramProgress?.disabled, true);
    await requested("send_file");
    await progress("send_file", "Sending");
    await delta("part", "Answer", "text");
    await completed("narration", "Nearly done");
    await completed("reply", "Done");
    assert.equal(attempts, 1);
    assert.ok(actions.includes("upload_document"));
    assert.deepEqual(state, {});
    ctx.telegram.request = request;
    ctx.telegram.startTyping = async () => { throw new Error("unavailable"); };
    await handleTelegramTurnStarted(ctx, "en");
    assert.equal(drafts.at(-1)?.text, "Thinking…");
  });
}

for (const key of ["scheduledSegmentId", "scheduledOccurrenceId"]) {
  test(key + " suppresses progress even with state from a previous turn", async () => {
    const { ctx, state, drafts, actions, requested, progress, delta, completed } = fixture();
    state.telegramProgress = { draftId: 123 };
    ctx.auth = { attributes: { [key]: "" } };
    assert.equal(isScheduledTelegramTurn(ctx.auth), true);
    await requested("bash");
    await progress("bash", "Running");
    await delta("part", "Scheduled result", "text");
    await completed("narration", "Scheduled narration");
    await handleTelegramTurnStarted(ctx, "en");
    assert.deepEqual(state, {});
    assert.deepEqual(drafts, []);
    assert.deepEqual(actions, []);
  });
}

test("the preview limit preserves whole Unicode characters across updates", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const { ctx, state, drafts, delta } = fixture();
  await handleTelegramTurnStarted(ctx, "en");
  const prefix = "x".repeat(3999);
  await delta("answer", prefix + "😀" + "y".repeat(1000), "text");
  const text = drafts.at(-1)?.text;
  assert.ok(typeof text === "string" && text.length <= 4000 && text.startsWith(prefix) && text.isWellFormed());
  now += 500;
  await delta("answer", "tail");
  assert.equal(drafts.length, 2);
  assert.equal(state.telegramProgress?.streamText, text);
  await delta("next", "x".repeat(3998) + "😀!", "text");
  assert.equal(drafts.at(-1)?.text, "x".repeat(3998) + "😀");
});

for (const [locale, thinking, file, service, fallback] of [
  ["en", "Thinking…", "Editing a file…", "Using a connected service…", "Working…"],
  ["zh", "思考中…", "正在编辑文件…", "正在使用已连接的服务…", "处理中…"],
  ["pt-BR", "Pensando…", "Editando um arquivo…", "Usando um serviço conectado…", "Trabalhando…"],
] as const) {
  test(locale + " localizes the initial status and tool fallbacks", async () => {
    const { ctx, drafts, requested } = fixture();
    await handleTelegramTurnStarted(ctx, locale);
    await requested("edit_file", { capability: { name: "edit_file", kind: "tool", label: "  " } });
    await requested("mcp__example__method");
    await requested("connector_execute_action");
    await requested("unrecognized_internal_id");
    assert.deepEqual(drafts.map(d => d.text), [thinking, file, service, fallback]);
  });
}

test("unlinking stops content delivery and clearing state retires the draft", async () => {
  const { ctx, state, drafts, requested, delta } = fixture();
  await handleTelegramTurnStarted(ctx, "en");
  ctx.isLinked = async () => false;
  await delta("part", "Private answer", "text");
  assert.equal(state.telegramProgress?.disabled, true);
  clearTelegramProgress(state);
  await requested("send_file");
  assert.deepEqual(state, {});
  assert.deepEqual(drafts.map(d => d.text), ["Thinking…"]);
});

test("parallel tools refresh their own visible progress and renew a long-running draft", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const { ctx, drafts, requested, progress } = fixture();
  await handleTelegramTurnStarted(ctx, "en");
  await requested("web_search");
  await requested("edit_file", {
    capability: { name: "edit_file", kind: "tool", label: "Edit /team/private" }, input: { path: "/team/private" },
  });
  assert.equal(drafts.at(-1)?.text, "Editing a file…");
  now += 500;
  await progress("web_search", "Collecting results");
  assert.equal(drafts.at(-1)?.text, "Collecting results");
  now += 4000;
  await progress("web_search", "Collecting results");
  assert.equal(drafts.length, 4);
  now += 21_000;
  await progress("web_search", "");
  assert.equal(drafts.length, 5);
  assert.deepEqual(drafts[4], drafts[3]);
});

test("opening a mid-turn interaction rotates draftId while keeping progress and streaming active afterwards", async () => {
  const { ctx, state, drafts, requested, delta } = fixture();
  await handleTelegramTurnStarted(ctx, "zh");
  const firstDraftId = state.telegramProgress?.draftId;
  await delta("before", "准备执行", "text");
  resetTelegramProgressForInteraction(state);
  const secondDraftId = state.telegramProgress?.draftId;
  assert.ok(secondDraftId && secondDraftId !== firstDraftId);
  assert.equal(state.telegramProgress?.locale, "zh");
  assert.equal(state.telegramProgress?.streamText, undefined);
  await requested("web_search");
  await delta("after", "已完成。", "text");
  assert.equal(drafts.at(-2)?.draft_id, secondDraftId);
  assert.equal(drafts.at(-2)?.text, "正在搜索网页…");
  assert.equal(drafts.at(-1)?.draft_id, secondDraftId);
  assert.equal(drafts.at(-1)?.text, "已完成。");
});

test("connector drafts keep narration on request and use safe app copy on refresh or without narration", async t => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const { ctx, drafts, requested, progress, completed } = fixture();
  const request = (name: string) => requested(name, {
    capability: { kind: "tool", name, label: "SECRET" }, input: { actionId: "notion.update_page" },
  });
  await handleTelegramTurnStarted(ctx, "zh");
  await completed("narration", "我会更新页面。");
  await request("integration_execute");
  assert.equal(drafts.at(-1)?.text, "我会更新页面。");
  now += 500;
  await progress("integration_execute", "PRIVATE");
  assert.equal(drafts.at(-1)?.text, "正在使用 Notion…");
  await request("mcp_execute");
  now += 26_000;
  await progress("mcp_execute", "PRIVATE");
  await request("integration_execute");
  assert.deepEqual(drafts.map(draft => draft.text), [
    "思考中…", "我会更新页面。", "正在使用 Notion…",
    "正在使用已连接的服务…", "正在使用已连接的服务…", "正在使用 Notion…",
  ]);
});
