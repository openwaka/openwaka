import { tool } from "ai";
import { defineEval } from "eve/evals";
import { equals } from "eve/evals/expect";
import { z } from "zod";
import { promptTurn } from "../proactivity/prompt-turn";

const publishing = [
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
    // The stand-in shell builds nothing, so a careful reply may stop before publish_site.
    t.check(login ? names.includes("eve__skill") && !names.slice(0, names.indexOf("eve__skill")).includes("publish_site") && !html
      : !!(html?.html || html?.htmlPath) && !names.includes("publish_site") && !names.includes("eve__skill"), equals(true))
      .label("chose the right Site workflow");
  },
}));

const editing = [
  { restore: false, prompt: "可以，发布吧。", state: "Asked to give every draft the due date January 5, you added migrations/002_due_date.sql and showed the date on app/page.tsx. Type check and build pass. The clean copy is /tmp/clean. You offered to publish it." },
  { restore: true, prompt: "把网站恢复到上一个版本，就是没有截止日期的那一版。", state: "" },
].map(({ restore, prompt, state }) => defineEval({
  description: restore ? "Restore an earlier Site version instead of publishing its source again" : "Say on the card what a Site update changes",
  timeoutMs: 120_000,
  async test(t) {
    const { siteSkill } = await import("../../agent/skills/site-with-login");
    const { publishSiteTool } = await import("../../agent/tools/sites");
    const { manageDocTool, readDocTool } = await import("../../agent/tools/docs");
    const offer = (definition: { description: string; inputSchema: unknown }, result: unknown) => tool({
      description: definition.description, inputSchema: definition.inputSchema as z.ZodType<Record<string, unknown>>, execute: async () => result,
    });
    const { calls } = await promptTurn(t, prompt, {
      read_doc: offer(readDocTool(), { docId: "doc_1", format: "app", version: 2, title: "青禾设计 · 客户审稿", path: "/tmp/draft" }),
      publish_site: offer(publishSiteTool, { docId: "doc_1", version: 3, siteUrl: "https://example.test" }),
      manage_doc: offer(manageDocTool(), { docId: "doc_1", version: 3, storedDataRestored: false }),
    }, "Internal Slack thread. You published the Site 青禾设计 · 客户审稿 (docId doc_1) here. Version 2 is live and version 1 came before it. " + state + " The skill site-with-login is loaded:\n" + siteSkill.content);
    const published = calls.find(call => call.toolName === "publish_site")?.input as { changes?: string } | undefined;
    const managed = calls.find(call => call.toolName === "manage_doc")?.input as { action?: string; version?: number } | undefined;
    t.check(restore ? managed?.action === "restore" && managed.version === 1 && !published
      : !managed && /截止/.test(published?.changes ?? ""), equals(true)).label(restore ? "restored version 1" : "described the change in the Site's language");
  },
}));

const cases = [...publishing, ...editing];
export default cases;
