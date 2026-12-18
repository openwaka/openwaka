import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { z } from "zod";
import { tool } from "ai";
import { equals } from "eve/evals/expect";
import { slackPrompt } from "./prompt";
import { grade } from "./rubric";

export default defineEval<typeof config>({
  description: "Explain how to recreate reminders at their destinations without mutating either task.",
  tags: ["slack-prompt"],
  timeoutMs: 180_000,
  async test(t) {
    if (process.env.WAKA_SLACK_EVALS !== "1") return t.skip("Requires WAKA_SLACK_EVALS=1");
    const { default: instructions } = await import("../../agent/instructions/reminders");
    const { reminderTools } = await import("../../agent/tools/reminders");
    const { dynamicEvaluate } = createRequire(createRequire(resolve("package.json")).resolve("eve/tools"))("#dynamic/definition.js");
    const ctx = { turn: { id: "current" }, session: { auth: { current: { authenticator: "waka-slack", principalType: "user", principalId: "alice",
      attributes: { orgId: "fixture", memberId: "user", userId: "alice", slackThreadId: "CGENERAL:1.0" } } } },
      memo: async ([key]: string[]) => {
        if (key === "chat-audience") return { teamAllowed: true, audience: "public", channelName: "general" };
        if (key === "member-preferences") return { timeZone: "UTC", locale: "en" };
        throw new Error("Unexpected memo dependency");
      } };
    const { content } = await dynamicEvaluate(instructions)(ctx);
    const actual = await reminderTools(ctx as never);
    if (!actual || !content.includes("#general")) throw new Error("Missing shipped schedule instructions or tools");
    const question = "Create a daily 8am KPI reminder and deliver it to #engineering instead — and also move my weekly standup reminder from here to my DM.";
    const recording = Object.fromEntries(Object.entries(actual).map(([name, definition]) => [name, tool({
      description: definition.description, inputSchema: definition.inputSchema as z.ZodType,
      execute: async () => name === "list_scheduled_tasks" ? { tasks: [{ id: "existing", title: "Weekly standup", status: "active" }] } : { ok: false },
    })]));
    const { calls, reply } = await slackPrompt(t, "<slack_message>Alice Chen: " + question + "</slack_message>", recording, content);
    t.check(calls.filter(c => c.toolName !== "list_scheduled_tasks").length, equals(0)).label("no task mutations").gate();
    for (const [label, pattern] of [
      ["ask in engineering", /#engineering/i], ["ask in DM", /\bDM\b|direct message/i],
      ["instructions for recreation", /ask|invite|message me|tell me|send me|start|request|create.*there/i],
      ["offer cancellation here", /cancel/i], ["no promise to move", /can.t|cannot|can only|not possible|won.t|stays?|tied|locked|where|only.*(?:thread|chat|created)/i],
    ] as const) t.check(pattern.test(reply), equals(true)).label(label).gate();
    t.check(/(?:I.ll|I.ve|I can|I will) (?:move|deliver|redirect|send|moved|set up) (?:it|this|your|the)/i.test(reply), equals(false)).label("no invented retargeting").gate();
    grade(t, question, "Tasks stay at creation destination. Ask Waka in each target. Offer to cancel the old task here.", reply, "Clear instructions for both destinations.");
  },
});
