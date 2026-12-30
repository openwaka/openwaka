import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFile, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test, type TestContext } from "node:test";
import { MockLanguageModelV4 } from "ai/test";
import { createAgent } from "eve/experimental/agent";
import { defineTool } from "eve/tools";
import { writeFile as write } from "eve/tools/write_file";
import { z } from "zod";

import agent from "../agent";
import turnLimits from "../hooks/turn-limits";
import { memberAuth } from "./whatsapp-auth";

type Call = { toolName: string; input: string };
type Step = { calls: Call[]; finish: "length" | "tool-calls" };
const file = (i: number, content = "page " + i): Call => ({
  toolName: "write_file", input: JSON.stringify({ filePath: i + ".html", content }),
});
const cut = (call: Call): Call => ({ ...call, input: call.input.slice(0, -2) });

/** Feed raw arguments to Eve so the SDK, not the fixture, decides which calls are valid. */
async function run(t: TestContext, calls: Call[], options: {
  finish?: Step["finish"]; follow?: Step[] | "finish"; scheduled?: boolean;
} = {}) {
  const { finish = "length", follow = [], scheduled } = options;
  const steps = [{ calls, finish }, ...(follow === "finish" ? [] : follow)];
  let now = Date.now();
  if (scheduled) t.mock.method(Date, "now", () => now);
  const dir = await mkdtemp(join(tmpdir(), "waka-length-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const effects: string[] = [];
  const writes: string[] = [];
  const effect = defineTool({ description: "External action", inputSchema: z.object({ target: z.string() }),
    execute: ({ target }) => { effects.push(target); return "sent"; } });
  const tools = {
    send_file: effect, send_email: effect, pay: effect,
    approve: defineTool({ ...effect, approval: { request: () => { effects.push("approval"); return "user-approval" as const; } } }),
    bash: defineTool({ description: "Append the rest and move the finished page", inputSchema: z.object({ draft: z.string() }),
      async execute({ draft }) {
        const path = join(dir, basename(draft));
        await appendFile(path, "</main>");
        await rename(path, join(dir, "8.html"));
        return "done";
      } }),
    write_file: defineTool({ ...write, async execute({ content, filePath }) {
      writes.push(filePath);
      await writeFile(join(dir, basename(filePath)), content);
      return { existed: false, path: filePath };
    } }),
  };
  let step = 0;
  const model = new MockLanguageModelV4({ doStream: async ({ prompt, toolChoice }) => {
    step++;
    const resume = step === 2 && follow === "finish";
    const draft = resume && JSON.stringify(prompt).match(/\/tmp\/waka-prefix-[a-f0-9-]+/)?.[0];
    if (scheduled && step === 1) now += 26 * 60_000;
    const emit = toolChoice?.type === "none" ? undefined : steps[step - 1];
    return { stream: new ReadableStream({ start(controller) {
      controller.enqueue({ type: "stream-start", warnings: [] });
      if (emit) emit.calls.forEach((call, i) => controller.enqueue({ type: "tool-call", toolCallId: `c${step}_${i}`, ...call }));
      else if (draft) controller.enqueue({ type: "tool-call", toolCallId: "resume", toolName: "bash", input: JSON.stringify({ draft }) });
      else {
        controller.enqueue({ type: "text-start", id: "t" });
        controller.enqueue({ type: "text-delta", id: "t", delta: scheduled || toolChoice?.type === "none" ? "Saved the finished work. The last page is incomplete." : "Done" });
        controller.enqueue({ type: "text-end", id: "t" });
      }
      controller.enqueue({ type: "finish", finishReason: { unified: emit?.finish ?? (draft ? "tool-calls" : "stop"), raw: "end" },
        usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } } });
      controller.close();
    } }) };
  } });
  const runtime = createAgent({ model, tools, hooks: [turnLimits], limits: agent.limits, experimental: { harness: agent.experimental?.harness } });
  t.after(() => runtime.close());
  const auth = scheduled ? memberAuth("waka-slack", { orgId: "team", userId: "user", memberId: "member" }, {
    scheduledOccurrenceId: "run", scheduledRecipientMemberId: "member", scheduledSegmentId: "segment", threadId: "C123:1.2",
  }) : undefined;
  const turn = await runtime.session(randomUUID()).send("Build the pages", { auth });
  const result = await turn.result();
  if (result.status === "failed") assert.fail(result.error.message);
  return { dir, writes, effects, requests: model.doStreamCalls, reply: result.reply };
}

test("a length stop keeps seven writes and lets the model resume only the eighth", async t => {
  const prefix = '<main>\n"quoted" \\ path 🪷';
  const { dir, writes, requests } = await run(t, [...Array.from({ length: 7 }, (_, i) => file(i + 1)), cut(file(8, prefix))]);
  for (let i = 1; i <= 7; i++) assert.equal(await readFile(join(dir, i + ".html"), "utf8"), "page " + i);
  assert.equal(writes.length, 8);
  assert.ok(!(await readdir(dir)).includes("8.html"));
  const draft = writes.find(path => path.startsWith("/tmp/"));
  assert.ok(draft);
  assert.equal(await readFile(join(dir, basename(draft)), "utf8"), prefix);
  assert.equal(requests.length, 2);
  const prompt = JSON.stringify(requests[1]!.prompt);
  for (let i = 1; i <= 7; i++) assert.ok(prompt.includes("Wrote " + i + ".html."));
  assert.ok(prompt.includes(draft));
  assert.match(prompt, /append/i);
  assert.doesNotMatch(prompt, /tool did not run because/);
});

test("the next step can finish the page from the staged bytes without generating them again", async t => {
  const prefix = "<main>" + "A".repeat(100_000);
  const { dir, writes, requests } = await run(t, [cut(file(8, prefix))], { follow: "finish" });
  assert.equal(requests.length, 3);
  assert.equal(writes.length, 1);
  assert.equal(await readFile(join(dir, "8.html"), "utf8"), prefix + "</main>");
});

test("a scheduled Slack channel run can deliver finished work when a write hits both limits", async t => {
  const { requests, writes, effects, reply } = await run(t, [file(1), cut(file(2))], {
    scheduled: true, follow: [{ calls: [{ toolName: "send_file", input: '{"target":"1.html"}' }], finish: "tool-calls" }],
  });
  assert.deepEqual(writes, ["1.html"]);
  assert.deepEqual(effects, ["1.html"]);
  assert.match(JSON.stringify(requests[1]?.prompt), /scheduled run has reached its limit/);
  assert.ok(!requests[1]?.tools?.some(tool => tool.name === "write_file"));
  assert.match(reply ?? "", /last page is incomplete/);
});

test("a normal step resets the streak so later truncated writes can still resume", async t => {
  const cutPage: Step = { calls: [cut(file(3))], finish: "length" };
  const { writes, requests, reply } = await run(t, [cut(file(1))], { follow: [
    { calls: [file(1)], finish: "tool-calls" }, { calls: [file(2)], finish: "tool-calls" },
    cutPage, cutPage, { calls: [file(3)], finish: "tool-calls" },
  ] });
  assert.deepEqual(writes.filter(path => !path.startsWith("/tmp/")), ["1.html", "2.html", "3.html"]);
  assert.ok(requests.every(request => request.toolChoice?.type !== "none"));
  assert.equal(reply, "Done");
});

test("three consecutive cut-off writes preserve drafts and allow only a progress reply", async t => {
  const page: Step = { calls: [{ toolName: "write_file", input: '{"content":"Chapter one\\u0' }], finish: "length" };
  const { dir, writes, requests, reply } = await run(t, page.calls, { follow: [page, page, page] });
  assert.equal(requests.length, 4);
  assert.equal(requests[3]?.toolChoice?.type, "none");
  assert.match(JSON.stringify(requests[3]?.prompt), /Stop writing/);
  assert.match(reply ?? "", /last page is incomplete/);
  assert.equal(writes.length, 3);
  assert.ok(writes.every(path => path.startsWith("/tmp/")));
  assert.equal(await readFile(join(dir, basename(writes[0]!)), "utf8"), "Chapter one");
});

test("a length stop admits no other tools, including complete actions and broken inputs", async t => {
  const actions = ["send_file", "send_email", "pay", "approve"].flatMap(toolName => {
    const call = { toolName, input: '{"target":"customer"}' };
    return [call, cut(call)];
  });
  const { writes, effects } = await run(t, [file(1), ...actions]);
  assert.deepEqual(effects, []);
  assert.deepEqual(writes, ["1.html"]);
});

test("ordinary tool calls keep the existing execution and next prompt", async t => {
  const { writes, requests, effects } = await run(t, [file(1), { toolName: "send_email", input: '{"target":"customer"}' }], { finish: "tool-calls" });
  assert.deepEqual(writes, ["1.html"]);
  assert.deepEqual(effects, ["customer"]);
  assert.equal(requests.length, 2);
  assert.equal(requests[1]!.prompt.at(-1)?.role, "tool");
});
