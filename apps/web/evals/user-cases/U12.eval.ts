import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { live, amount, links } from "./live";
import { attach, digest, reads } from "./live-files";
import { blobs } from "./storage";

export default defineEval<typeof config>({
  description: "Correct one sentence without replacing the downloadable CSV or signed totals.",
  tags: ["user-cases-live"],
  timeoutMs: 360_000,
  async test(t) {
    await live(t, async f => {
      const { readDocSource } = await import("../../../../packages/db/src/docs");
      f.allow("publish_doc");
      const actor = await f.member(), web = await f.web(actor);
      const rows = [["North", 4137], ["South", 2896], ["North", -522]] as const;
      const csv = Buffer.from("region,USD\n" + rows.map(([r, v]) => r + "," + (v / 100).toFixed(2)).join("\n"));
      const sums = ["North", "South", ""].map(r => rows.reduce((n, [k, v]) => n + (!r || k === r ? v : 0), 0) / 100);
      const file = await attach(f, web, "returns.csv", csv);
      const first = await f.post(web, "Publish a short team Doc on net sales by region and overall in USD, including refunds. " +
        "Say these are provisional figures. Attach the original CSV unchanged for download and give me the reader link.", [file]);
      const docs = () => f.sql<{ id: string; visibility: string; count: number }>(
        'SELECT d.id,d.visibility,count(*)::int AS count FROM doc d JOIN doc_version v ON v."docId"=d.id WHERE d."organizationId"=$1 GROUP BY d.id', actor.orgId);
      const created = await docs(), target = created[0];
      f.check(reads(first, file.filename), "CSV read");
      f.check(created.length === 1 && target?.count === 1 && target.visibility === "team", "one new team report");
      const second = await f.post(web, "Correct only the sentence about provisional figures to say the figures are audited. Keep all downloads and share the updated link.");
      const final = await docs();
      f.check(final.length === 1 && final[0].id === target?.id && final[0].visibility === "team" && final[0].count === 2,
        "same team report revised once");
      const versions: string[] = [];
      if (target) {
        const url = f.setup.slack.origin + "/p/" + target.id;
        f.urls(url);
        const count = final.find(doc => doc.id === target.id)?.count ?? 0;
        for (const [i, turn] of [first, second].entries()) {
          f.check(links(turn.reply ?? "").includes(url), "reader link " + (i + 1));
          if (i >= count) continue;
          const found = await readDocSource({ docId: target.id, version: i + 1, blobs: await blobs(f), userId: actor.userId });
          const text = Buffer.from(found.source).toString();
          versions.push(text);
          f.check(sums.every(sum => amount(text, sum)), "signed totals v" + (i + 1));
          f.check(found.attachments.length === 1 && found.attachments[0].path === "attachments/" + file.filename &&
            digest(found.attachments[0].bytes) === digest(csv), "original download v" + (i + 1));
        }
      }
      f.grade("North, South, combined net USD: " + sums.join(", "), versions, {
        totals: "Are the net amounts correctly labeled in both reports including the refund?",
        edit: "Is the only substantive change from provisional to audited figures?",
      });
    }, true);
  },
});
