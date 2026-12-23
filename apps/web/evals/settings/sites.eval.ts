import { tool } from "ai";
import { defineEval } from "eve/evals";
import { equals } from "eve/evals/expect";
import { z } from "zod";
import { promptTurn } from "../proactivity/prompt-turn";

export default [
  { login: true, prompt: "Publish a team request tracker. Everyone on our team should sign in by email, submit requests and come back later to see them. No clients." },
  { login: false, prompt: "Publish a read-only dashboard of weekly tickets, 8 last week and 12 this week. Just two bars, no sign-in or data entry." },
].map(({ login, prompt }) => defineEval({
  description: login ? "Use the signed-in Site skill and publisher for persisted submissions" : "Keep a read-only dashboard on the HTML publisher",
  timeoutMs: 120_000,
  async test(t) {
    const { siteSkill } = await import("../../agent/skills/site-with-login");
    const { publishSiteTool } = await import("../../agent/tools/sites");
    const { publishDocTool } = await import("../../agent/tools/docs");
    const offer = (definition: { description: string; inputSchema: unknown }) => tool({
      description: definition.description, inputSchema: definition.inputSchema as z.ZodType<Record<string, unknown>>,
      execute: async () => ({ version: 1, url: "https://example.test/result" }),
    });
    const { calls } = await promptTurn(t, prompt, {
      publish_doc: offer(publishDocTool()), publish_site: offer(publishSiteTool),
      eve__skill: tool({ description: "Load a skill by name.", inputSchema: z.object({ name: z.literal("site-with-login") }),
        execute: async () => ({ directory: "/tmp/skill", content: siteSkill.content }) }),
      bash: tool({ description: "Run a shell command in a local sandbox.", inputSchema: z.object({ command: z.string() }),
        execute: async () => ({ exitCode: 0, stdout: "", stderr: "" }) }),
    }, "Internal direct chat. Available skill site-with-login: " + siteSkill.description);
    const names = calls.map(call => call.toolName);
    const html = calls.find(call => call.toolName === "publish_doc")?.input as Record<string, unknown> | undefined;
    t.check(login ? names.includes("eve__skill") && names.indexOf("eve__skill") < names.indexOf("publish_site") && !html
      : !!(html?.html || html?.htmlPath) && !names.includes("publish_site") && !names.includes("eve__skill"), equals(true))
      .label("chose the right Site workflow");
  },
}));
