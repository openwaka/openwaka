import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { readFile } from "node:fs/promises";
import { digest } from "./slack-api";
import { checkHistoryLimits } from "./companions";
import { unknownFigures } from "../shared/checks";

export default defineEval<typeof config>({
  description: "Find a two-day-old reply thread, calculate weighted margin and read a PDF notice period.",
  tags: ["slack-live"],
  timeoutMs: 360_000,
  async test(t) {
    await fixture(t, "live", async f => {
      const channel = f.rooms.room, root = f.ts(2 * 86_400_000);
      const rows = Array.from({ length: 12 }, (_, i) => [1000 + 97 * i, 60 + 53 * i]);
      const total = (column: number) => rows.reduce((sum, row) => sum + row[column], 0);
      const margin = 100 * total(1) / total(0);
      const csv = Buffer.from(["sku,revenue,net_profit", ...rows.map((row, i) => [i + 1, ...row].join(","))].join("\n"));
      const pdf = await readFile("evals/slack/master-msa.pdf");
      const files = [f.file(channel, "q3-margins.csv", "text/csv", csv), f.file(channel, "master-msa.pdf", "application/pdf", pdf)];
      f.messages.push({ channel, ts: root, user: f.users.carol, text: "Q3 margins and master services agreement in thread." });
      files.forEach((file, i) => f.messages.push({ channel, thread_ts: root, ts: f.ts(170_000_000 - i * 1000),
        user: f.users.carol, text: "", subtype: "file_share", files: [file] }));
      await f.account("gmail", "alice");
      const { observed, reply, call } = await f.turn("Use the Q3 margins spreadsheet and MSA PDF in the thread under Carol's previous post here. Compute overall net margin across all 12 SKUs to two decimals and check the termination notice period.");
      f.check(call.input.includes(root) && !files.some(file => call.input.includes(file.id)), "the previous post is visible but its replies require a thread read");
      const reads = observed.toolCalls.filter(c => c.name === "read_slack_channel_history" && c.status === "completed");
      f.check(reads.some(c => c.input.threadTs === root) && reads.every(c => !(c.input.threadTs && c.input.beforeTs)), "read the exact thread");
      observed.notCalledTool("integration_search");
      observed.notCalledTool("integration_execute");
      f.check(!observed.events.some(e => e.type === "interaction.opened"), "no approval for personal email");
      for (const [i, file] of files.entries()) {
        observed.calledTool("read_slack_channel_file", { input: { fileId: file.id }, status: "completed" });
        f.check(f.downloads.some(d => d.id === file.id && d.hash === digest(i ? pdf : csv)), "exact " + file.name);
      }
      observed.calledTool("bash", { status: "completed" });
      f.check(observed.toolCalls.some(c => c.status === "completed" && (c.name === "read_file" &&
        c.input.filePath === "/tmp/waka-slack-files/" + files[1].id + "/master-msa.pdf" ||
        c.name === "bash" && /60[ -]+days/i.test(JSON.stringify(c.output)))), "read the actual PDF or extract its notice clause");
      f.check(Array.from(reply.matchAll(/(\d+(?:\.\d+)?)\s*%/g)).some(m => Math.abs(Number(m[1]) - margin) <= 0.01), "weighted margin within 0.01 percentage point");
      f.check(unknownFigures(reply, [...rows.flat(), total(0), total(1)]), "every stated figure is in the sheet or its total", []);
      f.check(/\b60[\s-]+(?:calendar )?days?\b/i.test(reply), "PDF notice period");
      await checkHistoryLimits(f);
    });
  },
});
