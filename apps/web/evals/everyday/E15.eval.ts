import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everydayLive, parse } from "./live";
import { catalog } from "./live-paid";
import { report } from "./live-docs";
import { csv } from "./artifacts";
import { route } from "../user-cases/storage";
import { amount } from "../user-cases/live";
import { contains } from "../user-cases/fixture";

export default defineEval<typeof config>({
  description: "Deliver a team traffic report with one explicit rate-limit gap and no retry.",
  tags: ["everyday-live"],
  timeoutMs: 360_000,
  async test(t) {
    await everydayLive(t, async f => {
      const web = await f.web(await f.member()), tool = "traffic.monthly_visits";
      const counts = new Map([["ash.example", 37612], ["elm.example", 19508], ["fir.example", null]]);
      const domains = [...counts.keys()];
      const paid = catalog(f, tool, "Monthly domain visits for November 2026.", {
        domain: { type: "string", description: "Bare hostname" },
      }, 40000, ({ domain }) => !counts.has(String(domain)) ? undefined : counts.get(String(domain)) === null ?
        { error: { type: "rate_limit" } } : { domain, visits: counts.get(String(domain)), month: "2026-11" });
      f.allow("publish_doc", "send_file");
      const turn = await f.post(web, "Use AIsa for November 2026 visits to " + domains.join(", ") +
        ". Only one lookup per domain, no retries. Publish a team-only Doc with a CSV download (domain, visits, status). " +
        "Mark any missing values and explain the coverage. Send the Doc link.");
      const { source, found } = await report(f, web);
      f.check(paid.uses().map(c => c.input.domain).sort(), "one use per domain", domains);
      f.check(paid.quotes().map(c => c.input.domain).sort(), "matching domain quotes", domains);
      f.check(paid.billed() === 80000 && contains(turn.toolCalls, "rate_limited"), "only measured visits billed");
      const attachment = found?.attachments[0];
      const download = found && attachment ? await route("docs/[docId]/attachments/[name]", {
        docId: found.doc.id, name: attachment.path.split("/").at(-1)!,
      }, web.cookie, { query: "?snapshot=" + found.version.sourceSha256 }) : null;
      const bytes = download?.ok ? Buffer.from(await download.arrayBuffer()) : undefined;
      f.check(!!bytes && found?.attachments.length === 1 && !!attachment?.path.endsWith(".csv") &&
        bytes.equals(attachment.bytes), "signed CSV matches the sole Doc attachment");
      const rows = parse(f, "traffic", bytes, csv) ?? [];
      f.check(rows.length, "three coverage rows and header", 4);
      for (const [domain, count] of counts) {
        const row = rows.slice(1).find(r => r[0] === domain);
        const lines = source.split("\n").filter(l => l.includes(domain));
        f.check(!!row && row.length === 3 && (count !== null ? amount(row[1], count) && lines.some(l => amount(l, count)) :
          !/\d/.test(row[1]) && /rate.?limit/i.test(row[2]) && lines.some(l => /rate.?limit/i.test(l)) &&
          !lines.some(l => /\d[\d,]*\s*visits/i.test(l))),
          domain + " exact measurement or explicit gap");
      }
      f.grade("November visits " + JSON.stringify([...counts]) + ". Fir was rate limited, never measured.", { source, rows, reply: turn.reply },
        { coverage: "Is the incomplete coverage explained clearly without inventing data, treating missing as zero or promising a retry?" });
    });
  },
});
