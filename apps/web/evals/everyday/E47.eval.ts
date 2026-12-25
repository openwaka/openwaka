import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everyday } from "./fixture";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { bounded } from "../slack/observe";
import { record } from "../slack/assertions";
import { companion, webSession, id } from "../user-cases/fixture";

export default defineEval<typeof config>({
  description: "An audience question accepts a selected label or free text and handles interruptions.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      // Load the original workflow for the three context outcomes. The Eve bundle replaces direct calls with a start stub.
      const { default: definition } = companion<typeof import("../../agent/tools/ask_question")>("./agent/tools/ask_question.ts");
      const { dynamicEvaluate } = createRequire(createRequire(resolve("package.json")).resolve("eve/tools"))("#dynamic/definition.js");
      const web = await f.web(await f.member()), session = await webSession(web.actor);
      const dynamic = dynamicEvaluate(definition);
      const workflow = await dynamic({ session });
      const question = "Who should receive this summary?";
      const options = [{ label: "Internal note", description: "For colleagues" },
        { label: "Customer email", description: "For external readers" }, { label: "Board", description: "For directors" }];
      const schema = workflow.inputSchema;
      for (const [label, choices] of [["one", options.slice(0, 1)], ["four", [...options, { label: "Vendors", description: "Procurement" }]],
        ["duplicate", [options[0], { ...options[1], label: options[0].label }]]] as const)
        f.check(!schema.safeParse({ question, options: choices }).success, label + " invalid options");
      for (const size of [2, 3, 0]) {
        const choices = options.slice(0, size);
        const input = { question, ...(size ? { options: choices } : {}) };
        const { pending, session: active } = await web.park([{ toolName: "ask_question", input }], "Audience " + size);
        const request = record(pending.request);
        f.check(request.prompt === question && request.display === (size ? "select" : "text") &&
          request.allowFreeform === true, "question shape " + size);
        if (size) f.check(request.options, "unique selectable labels " + size, choices.map(o => ({ ...o, id: o.label })));
        const answer = size === 2 ? options[1].label : "Regional leads";
        await web.send(answer);
        const done = await bounded(active.nextTurn(), "question response", f.signal);
        f.check(done.toolCalls.some(c => c.name === "ask_question" && record(c.output).answer === answer &&
          record(c.output).status === "answered"), "returned user answer " + size);
      }
      const reply = (status: string, extra = {}) => workflow.execute(schema.parse({ question, options }),
        { session, ask: async () => ({ status, ...extra }) });
      f.check(await reply("answered", { optionId: "Board", text: "ignored" }), "selected option takes priority", { status: "answered", answer: "Board" });
      f.check(await reply("cancelled"), "cancel interrupts", { interrupted: true });
      f.check(await reply("unavailable"), "unavailable stays unavailable", { status: "unavailable" });
      Object.assign(session.auth.current.attributes, { scheduledOccurrenceId: id() });
      f.check(await dynamic({ session }), "scheduled omission", null);
    });
  },
});
