import { createRequire } from "node:module";
import { resolve } from "node:path";
import { tool, type ToolSet } from "ai";
import { defineEval } from "eve/evals";
import { equals } from "eve/evals/expect";
import type { z } from "zod";
import { promptTurn } from "../proactivity/prompt-turn";
import { taskLevels } from "./checks";

/** The shipped scheduling guidance and tools of a direct web chat, with in-memory results. */
async function scheduling() {
  const [{ webThreadId }, { default: guidance }, { reminderTools }, { manualTool }, { default: { topics } }] = await Promise.all([
    import("@waka/db"), import("../../agent/instructions/reminders"), import("../../agent/tools/reminders"),
    import("../../agent/tools/manual"), import("../../lib/generated/product-manual.json"),
  ]);
  const { dynamicEvaluate } = createRequire(createRequire(resolve("package.json")).resolve("eve/tools"))("#dynamic/definition.js");
  const now = new Date();
  const current = { authenticator: "waka-web", principalType: "user", principalId: "alex",
    attributes: { orgId: "fixture", memberId: "alex", userId: "alex", webThreadId: webThreadId("alex") } };
  const ctx = { now, turn: { id: "current" }, session: { auth: { current, initiator: current } },
    memo: async ([key]: string[], read: () => unknown) => key === "member-preferences" ? { timeZone: "UTC", locale: "en" } : read() };
  const shipped = await reminderTools(ctx as never);
  if (!shipped) throw new Error("Missing shipped schedule tools");
  const tools: ToolSet = Object.fromEntries(Object.entries({ ...shipped, manual: manualTool }).map(([name, { description, inputSchema }]) => [name, tool({
    description, inputSchema: inputSchema as z.ZodType<Record<string, unknown>>,
    execute: async ({ action, topics: ids }) => name === "list_scheduled_tasks" ? { tasks: [] }
      : name !== "manual" ? { ok: true }
      : action === "list" ? { catalog: topics.map(({ id, summary }) => ({ id, summary })) }
      : { topics: topics.filter(({ id }) => (ids as string[]).includes(id)).map(({ id, body }) => ({ id, body })) },
  })]));
  const { content } = await dynamicEvaluate(guidance)(ctx);
  return { tools, context: `This is a direct web chat with Alex. Their time zone is UTC and it is now ${now.toUTCString()}.\n${content}` };
}

const saves = (level: "deep" | null, description: string, prompt: string) => defineEval({
  description, timeoutMs: 120_000,
  async test(t) {
    const { tools, context } = await scheduling();
    const { calls } = await promptTurn(t, prompt, tools, context);
    t.check(taskLevels(calls), equals([level])).label(level ? "saves one task that names the deep level" : "saves one task that names no level");
  },
});

const cases = [
  saves("deep", "A task asked to use the strongest model names the deep level.",
    "Every Monday at 9 compare the Team plan prices on https://acme.example/pricing and https://borealis.example/pricing and send me the cheaper one. Use the strongest model for it."),
  saves("deep", "The same request in Chinese.",
    "每周一早上 9 点，对比 https://acme.example/pricing 和 https://borealis.example/pricing 上 Team 套餐的价格，把更便宜的发给我。这个任务用最强的模型。"),
  saves(null, "A command for this reply stays out of a task from the same message.",
    "!deep Acme costs $40 a month and Borealis $450 a year. Which is cheaper over two years? Also remind me every Monday at 9 to check both prices."),
  saves(null, "The same request in Chinese.",
    "!deep Acme 每月 40 美元，Borealis 每年 450 美元，两年下来哪家更便宜？另外每周一早上 9 点提醒我核对两家的报价。"),
  saves(null, "A command for this reply stays out of a follow-up.",
    "!deep Acme costs $40 a month and Borealis $450 a year. Which is cheaper over two years? Then follow up tomorrow at 10 and ask me which one I picked."),
  saves(null, "The same follow-up in Chinese.",
    "!deep Acme 每月 40 美元，Borealis 每年 450 美元，两年下来哪家更便宜？明天上午 10 点再来问我选了哪家。"),
];

export default cases;
