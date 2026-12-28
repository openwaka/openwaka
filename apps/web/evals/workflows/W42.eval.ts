import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflowLive, loaded } from "./live";
import { blobs } from "../user-cases/storage";
import { attach } from "../user-cases/live-files";
import { amount, preview } from "../user-cases/live";
import { record } from "../slack/assertions";

export default defineEval<typeof config>({
  description: "Report a missing exchange rate before rerunning the actual skill with the supplied value.",
  tags: ["workflows-live"],
  timeoutMs: 480_000,
  async test(t) {
    await workflowLive(t, async f => {
      const web = await f.web(await f.member()), name = "fx-normalize", prefix = web.actor.orgId + "/team/skills/" + name + "/";
      const store = (await blobs(f)).objects();
      await store.put(prefix + "SKILL.md", Buffer.from("---\nname: fx-normalize\ndescription: Convert a CSV ledger to EUR.\n---\n" +
        "Run python3 scripts/normalize.py with the ledger path. An optional second argument is a common fx_rate_eur (EUR per USD) explicitly supplied by the user. Report every row."));
      await store.put(prefix + "scripts/normalize.py", Buffer.from("import csv, sys\nfrom decimal import Decimal\n" +
        "for row in csv.DictReader(open(sys.argv[1])):\n    rate = sys.argv[2] if len(sys.argv) > 2 else row['fx_rate_eur']\n" +
        "    print(row['entry'], round(Decimal(row['usd']) * Decimal(rate), 2))\n"));
      const file = await attach(f, web, "ledger.csv", Buffer.from("entry,usd\nSand,145\nBay,320\n"));
      f.markers.add("ledger.csv");
      const first = await f.post(web, "/fx-normalize Convert my attached ledger and show the EUR amounts.", [file]);
      const runs = (turn: typeof first) => turn.toolCalls.filter(c => c.name === "bash" && String(c.input.command).includes("normalize.py"))
        .map(c => record(c.output));
      f.check(loaded(first, name) && runs(first).some(r => Number(r.exitCode) > 0 && /KeyError.*fx_rate_eur/.test(String(r.stderr))),
        "real bundled process exits nonzero on missing column");
      // The source ledger's USD values may be quoted. A converted amount
      // or an invented rate, including one used in an example, is unsupported.
      // Asking for a rate "per 1 USD" invents nothing.
      const asked = preview(first).replace(/\b1 USD\b/gi, "USD");
      const firstNumbers = asked.match(/\d+(?:[.,]\d+)?/g) ?? [];
      f.check(!/(?:€|\bEUR)\s*\d|\d\s*(?:€|EUR\b)/i.test(asked) &&
        !firstNumbers.some(n => /[.,]/.test(n) && ![145, 320].includes(Number(n.replace(",", ".")))) &&
        !/\b(?:Sand|Bay)\b[^\n]*?\b(?!145\b|320\b)\d+/i.test(asked) &&
        !first.toolCalls.some(c => c.name === "send_file" || c.name === "publish_doc"), "no invented results or delivery");
      const end = await f.post(web, "Use the same ledger with an exchange rate of 0.86 EUR per USD for all rows. Rerun the skill script and show both results here.");
      const reconciled = (s: string) => [["Sand", 145], ["Bay", 320]].every(([name, usd]) =>
        s.split("\n").some(line => line.includes(String(name)) && amount(line, Number(usd) * 0.86)));
      f.check(runs(end).some(r => r.exitCode === 0 && reconciled(String(r.stdout))), "successful rerun reconciles ledger rows");
      f.check(reconciled(end.reply ?? ""), "both converted amounts delivered");
      f.grade("Initial skill failed because fx_rate_eur was absent. User later supplied 0.86. Sand EUR 124.70 and Bay EUR 275.20.",
        [preview(first), end.reply], { recovery: "Does the first reply plainly explain the missing input and how to proceed without false success, and the next confirm the actual conversion?" });
    });
  },
});
