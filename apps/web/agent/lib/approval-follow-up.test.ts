import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { MockLanguageModelV4 } from "ai/test";
import { defineTool } from "eve/tools";
import { z } from "zod";

import { followUpHarness, followUpPolicy } from "./approval-follow-up";
import { approvalIntent } from "./approval-questions";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
const { createCoreSession } = requireEve("#embed/core-entry.js");

test("missing or uncertain judgments leave approval to the requester", () => {
  assert.equal(approvalIntent(undefined, 0), "ask");
  assert.equal(approvalIntent(1, NaN), "ask");
  assert.equal(approvalIntent(0.2, 0.5, 0.2), "ask");
  assert.equal(approvalIntent(0, 0.9, 0), "stop");
  assert.equal(approvalIntent(0.9, 0, 0), "approve");
});

for (const scenario of ["question", "twice", "read", "write", "another member", "repeat", "cancel", "agree", "task discussion", "discover", "discover twice"]) {
  test("pending approval after " + scenario, async t => {
    for (const key of ["AI_GATEWAY_API_KEY", "VERCEL_OIDC_TOKEN", "VERCEL"]) {
      const value = process.env[key];
      delete process.env[key];
      t.after(() => { if (value !== undefined) process.env[key] = value; });
    }
    let steps = 0, executions = 0;
    const discovery = scenario === "discover" ? 1 : scenario === "discover twice" ? 2 : 0;
    const model = new MockLanguageModelV4({ doStream: async () => {
      const step = ++steps;
      const tool = step <= discovery ? "lookup" : step === discovery + 1 || (step === 2 && ["agree", "repeat", "task discussion"].includes(scenario)) ? "send"
        : (discovery && step <= discovery + 3) || step === 2 && ["read", "write"].includes(scenario) ? "lookup" : undefined;
      return { stream: new ReadableStream({ start(controller) {
        controller.enqueue({ type: "stream-start", warnings: [] });
        if (tool) controller.enqueue({ type: "tool-call", toolCallId: "call" + step, toolName: tool, input: '{"to":"test"}' });
        else {
          controller.enqueue({ type: "text-start", id: "t" });
          controller.enqueue({ type: "text-delta", id: "t", delta: "Answer" });
          controller.enqueue({ type: "text-end", id: "t" });
        }
        controller.enqueue({ type: "finish", finishReason: { unified: tool ? "tool-calls" : "stop", raw: "end" },
          usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } } });
        controller.close();
      } }) };
    } });
    const inputSchema = z.object({ to: z.string() });
    const session = createCoreSession({ agent: {
      model, defaultTools: false, harness: followUpHarness(async () => scenario === "cancel" ? "stop" : ["agree", "task discussion"].includes(scenario) ? "approve" : "ask"), approval: followUpPolicy,
      tools: {
        lookup: defineTool({ description: "Check", inputSchema, execute: () => ({ operationType: scenario }) }),
        send: defineTool({ description: "Send", inputSchema, approval: () => steps === discovery + 1 ? "user-approval" : "approved",
          execute(input) { assert.equal(input.to, "test"); executions++; return "ok"; } }),
      },
    } });
    t.after(() => session.close());
    const member = (id: string) => ({ auth: { authenticator: "waka-web", principalId: id, principalType: "user",
      attributes: { orgId: "team", memberId: id, userId: id, ...(scenario === "task discussion" && { webThreadId: "web:me:discuss-one" }) } } });
    const owner = member("me");
    const first = await session.send("send", owner);
    await session.send(scenario === "cancel" ? "Cancel" : scenario === "task discussion" ? "可以" : scenario === "agree" ? "Send" : "why?", scenario === "another member" ? member("other") : owner);
    if (scenario === "twice") await session.send("what?", owner);
    const pending = await session.pending();
    if (scenario === "agree") {
      assert.equal(executions, 1);
      assert.equal(pending.length, 0);
      return;
    }
    if (scenario === "another member") {
      assert.equal(steps, 1);
      assert.deepEqual(pending.map((item: { interactionId: string }) => item.interactionId), first.openInteractionIds);
    }
    assert.equal(executions, 0);
    if (scenario === "another member") return;
    if (scenario === "write" || scenario === "cancel") return assert.equal(pending.length, 0);
    assert.equal(pending.length, 1);
    const id = pending[0].interactionId;
    assert.notEqual(id, first.openInteractionIds[0]);
    const events: string[] = [];
    for await (const event of session.stream({ follow: false })) {
      if (event.type === "content.completed" && event.data.phase === "reply") events.push(event.data.value);
      if (event.type === "interaction.opened") events.push("card");
    }
    assert.deepEqual(events, ["card", ...(scenario === "twice" ? ["Answer", "card"] : []),
      ...(["repeat", "task discussion"].includes(scenario) ? [] : ["Answer"]), "card"]);
    await session.answer(first.openInteractionIds[0], { optionId: "approve" });
    assert.equal(executions, 0);
    await session.answer(id, { optionId: "approve" });
    await session.answer(id, { optionId: "approve" });
    assert.equal(executions, 1);
  });
}
