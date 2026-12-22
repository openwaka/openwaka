import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { bash, pixel } from "./files";
import { record } from "../slack/assertions";
import { contains, webSession } from "../user-cases/fixture";
import { blobs } from "../user-cases/storage";
import { everyday, turn } from "./fixture";

export default defineEval<typeof config>({
  description: "A rendered table, Mermaid chart and local PNG survive Doc publication.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const { readDocHtml, readDocSource } = await import("../../../../packages/db/src/docs");
      const { webFetchTool } = await import("../../agent/tools/web_fetch");
      const web = await f.web(await f.member()), blobsStore = await blobs(f);
      const markdown = "|Site|Units|\n|---|---|\n|Port|19|\n\n```mermaid\npie title Cargo\n  \"Port\": 19\n  \"Yard\": 8\n```\n\n![Chart](./assets/pixel.png)\n";
      const run = await turn(web, [bash("mkdir -p assets && echo " + pixel.toString("base64") +
        " | base64 -d > assets/pixel.png && echo " + Buffer.from(markdown).toString("base64") + " | base64 -d > review.md"),
        [{ toolName: "publish_doc", input: { title: "Cargo", markdownPath: "review.md" } }]], "Render report");
      const result = record(run.observed.toolCalls.find(c => c.name === "publish_doc")?.output);
      const input = { docId: String(result.docId), userId: web.actor.userId, blobs: blobsStore };
      const html = Buffer.from((await readDocHtml(input)).bytes).toString(), source = await readDocSource(input);
      f.check(contains(result.warnings, "Mermaid syntax is checked by the reader"), "reader syntax warning");
      f.check(/<table[ >]/.test(html) && /<td[^>]*>19<\/td>/.test(html) && html.includes("pie title Cargo") &&
        html.includes("data:image/png;base64," + pixel.toString("base64")), "rendered table diagram and inline asset");
      f.check(Buffer.from(source.source).toString() === markdown && source.assets.length === 1 &&
        Buffer.from(source.assets[0].bytes).equals(pixel), "stored Markdown and PNG");
      const bad = await turn(web, [[{ toolName: "publish_doc", input: { title: "Unsafe", markdown: "![blocked](file:///tmp/review.png)" } }]], "Reject local resource");
      f.check(bad.observed.toolCalls[0]?.status === "failed" &&
        (await f.sql('SELECT id FROM doc WHERE "organizationId"=$1', web.actor.orgId)).length === 1, "resource rejected before publish");
      const project = webFetchTool(await webSession(web.actor)).toModelOutput!;
      for (const [contentType, size] of [["text/html", 199], ["text/html", 200], ["text/html", 700], ["application/json", 10]] as const) {
        const content = "  " + "x".repeat(size) + "  ";
        const view = await project({ url: "https://example.test/report", contentType, content, truncated: false }, {} as never);
        f.check(contains(view, "Almost no text came back") === (size === 199) && contains(view, content.trim()), contentType + " trimmed " + size);
      }
    });
  },
});
