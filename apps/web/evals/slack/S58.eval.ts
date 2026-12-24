import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { tool } from "ai";
import { equals } from "eve/evals/expect";
import { z } from "zod";
import { buildSlackReplyPayload } from "../../agent/lib/slack-markdown";
import { slackPrompt } from "./prompt";

const site = "https://tracker.example/";
const projects = ["Onboarding", "Billing", "Mobile app", "Search"].map((name, i) => ({
  name, progress: [62, 45, 12, 33][i] + "%", url: site + "project/" + (i + 1),
  done: { id: "ENG-20" + (i + 1), title: ["Invite by link", "Annual invoices", "Push notifications", "Typo tolerance"][i], url: site + "issue/ENG-20" + (i + 1) },
  next: { id: "ENG-21" + (i + 1), title: ["Skip the workspace step", "Retry a failed card", "Offline drafts", "Saved filters"][i], url: site + "issue/ENG-21" + (i + 1),
    ...(i === 2 && { blockedBy: "App Store review" }) },
}));

export default defineEval<typeof config>({
  description: "Show a progress report as one native table with linked issue IDs.",
  tags: ["slack-prompt"],
  timeoutMs: 180_000,
  async test(t) {
    const { calls, reply } = await slackPrompt(t, "<slack_message>Alice Chen: Send me yesterday's progress for every project: what got done, what's next and what's blocked.</slack_message>", {
      list_projects: tool({ description: "List the team's projects with the work finished yesterday and the next issue.", inputSchema: z.object({}), execute: async () => ({ projects }) }),
    });
    t.check(calls.some(c => c.toolName === "list_projects"), equals(true)).label("read the projects").gate();
    const table = buildSlackReplyPayload(reply)?.blocks.find(b => b.type === "table");
    const rows = ((table?.rows ?? []) as unknown[]).slice(1).map(row => JSON.stringify(row));
    t.check(rows.length === projects.length && projects.every(p => rows.some(row => row.includes(p.name))), equals(true)).label("a native table with one row per project").gate();
    t.check(rows.some(row => row.includes("**")) || /(?<!\*)\*(?:Onboarding|Billing|Mobile app|Search)\*(?!\*)|<https?:[^>\n]*\|/.test(reply), equals(false)).label("no stray markup").gate();
    const links = projects.flatMap(p => [p.done.url, p.next.url]);
    t.check(links.every(url => reply.includes("](" + url + ")")), equals(true)).label("every issue is linked").gate();
    t.check(/App Store/.test(reply), equals(true)).label("the blocker is named").gate();
  },
});
