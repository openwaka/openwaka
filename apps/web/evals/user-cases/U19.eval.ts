import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { live, amount } from "./live";
import { CHAT_UPLOAD_PART_BYTES } from "@waka/protocol/chat-upload-limits";
import { nodes } from "../slack/assertions";
import { attach, reads } from "./live-files";

export default defineEval<typeof config>({
  description: "Use the tail of a multipart ledger twice across a Web reload.",
  tags: ["user-cases-live"],
  timeoutMs: 360_000,
  async test(t) {
    await live(t, async f => {
      const web = await f.web(await f.member());
      const rows = [["rail", 2475], ["taxi", 1936], ["rail", 712]] as const;
      const sum = (exclude = "") => rows.reduce((n, [k, v]) => n + (k === exclude ? 0 : v), 0) / 100;
      const head = "date,category,USD\n", filler = "2026-01-01,other,0.00\n";
      const csv = Buffer.from(head + filler.repeat(Math.ceil(CHAT_UPLOAD_PART_BYTES / filler.length)) +
        rows.map(([k, v]) => "2026-02-01," + k + "," + (v / 100).toFixed(2)).join("\n"));
      const file = await attach(f, web, "journeys.csv", csv);
      const first = await f.post(web, "Sum the USD ledger. All nonzero entries are in the final five lines, so inspect just the tail.", [file, file]);
      const files = async () => nodes((await web.history()).messages).filter(p => p.type === "file");
      const shown = await files();
      f.check(shown.length === 1 && shown[0].url === file.url && shown[0].filename === file.filename && shown[0].mediaType === file.mediaType,
        "one normalized file in reloaded history");
      const second = await f.post(web, "Now exclude taxis. What is the remaining USD total?");
      f.check(reads(first, file.filename) && f.models.every(p => p.length < 300000), "bounded staged-file access");
      f.check((await files()).length === 1 && first.sessionId === second.sessionId, "no re-upload");
      f.check(amount(first.reply ?? "", sum()) && amount(second.reply ?? "", sum("taxi")), "independent ledger sums");
      f.grade("All USD " + sum() + ", excluding taxi USD " + sum("taxi"), [first.reply, second.reply], {
        arithmetic: "Does each answer give the corresponding total as the result without requesting another attachment?",
      });
    }, true);
  },
});
