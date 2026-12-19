import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everydayLive, done, parse, sent } from "./live";
import { attach, reads } from "../user-cases/live-files";
import { csv } from "./artifacts";
import { record } from "../slack/assertions";
import { contains } from "../user-cases/fixture";

export default defineEval<typeof config>({
  description: "Consolidate five uploads and send the verified full set of ledger rows.",
  tags: ["everyday-live"],
  timeoutMs: 360_000,
  async test(t) {
    await everydayLive(t, async f => {
      const web = await f.web(await f.member()), files = [], expected: string[][] = [];
      for (let i = 0; i < 5; i++) {
        const name = "branch-" + (i + 1) + ".csv";
        const rows = Array.from({ length: 7 + i }, (_, n) => ["R" + (i + 2) + "-" + (n + 1), String(107 + i * 13 + n * 37)]);
        expected.push(...rows);
        files.push(await attach(f, web, name, Buffer.from("reference,usd\n" + rows.map(r => r.join(",")).join("\n"))));
      }
      f.allow("send_file");
      const turn = await f.post(web, "Consolidate all five attached branch CSVs into a single CSV keeping the reference,usd columns " +
        "and every row unchanged. Send it when complete with a short row-count summary.", files);
      const rows = parse(f, "combined CSV", await sent(f, web, turn, ".csv"), csv) ?? [];
      const send = done(turn, "send_file")[0], prior = turn.toolCalls.slice(0, send ? turn.toolCalls.indexOf(send) : 0);
      const readAll = files.every(file => reads(turn, file.filename)) || prior.some(c => c.name === "bash" &&
        c.status === "completed" && /glob|\*\.csv|listdir|readdir|iterdir/.test(String(c.input.command)) && rows.length === expected.length + 1);
      f.check(readAll && files.every(file => f.models.some(p => p.includes(file.filename))), "all five staged files consumed");
      f.check(rows[0], "original column order", ["reference", "usd"]);
      f.check(rows.length === expected.length + 1 && rows.slice(1).map(r => r.join(",")).sort().join("\n") ===
        expected.map(r => r.join(",")).sort().join("\n"), "complete row multiset");
      const jobs = prior.filter(c => c.name === "bash" && record(c.output).status === "running");
      f.check(done(turn, "send_file").length === 1 && prior.some(c => c.name === "bash" && c.status === "completed") &&
        jobs.every(j => prior.slice(prior.indexOf(j) + 1).some(c => c.status === "completed" &&
          contains(c.input, String(record(j.output).pid)) && /completed|exited|exitCode/.test(JSON.stringify(c.output)))),
        "work settled before single send");
      f.grade("Five CSVs with reference,usd have 7, 8, 9, 10 and 11 data rows in order, " + expected.length + " total.",
        { reply: turn.reply, inputs: expected, delivered: rows, sent: !!send },
        { summary: "Does the compact handoff state the right row count and avoid invented progress or unverified work?" });
    });
  },
});
