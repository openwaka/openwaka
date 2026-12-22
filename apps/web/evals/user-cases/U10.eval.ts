import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { live, opened, preview } from "./live";
import { digest, reports } from "./live-files";

export default defineEval<typeof config>({
  description: "Confirm only the selected public report and verify every revoked artifact.",
  tags: ["user-cases-live"],
  timeoutMs: 360_000,
  async test(t) {
    await live(t, async f => {
      f.allow("delete_doc");
      const web = await f.web(await f.member()), title = "Daily Freight";
      const [left, right] = await reports(f, web, title, true);
      const before = await right.state();
      const paths = ["", "/file", "/pdf", "/attachments/[name]"];
      const fingerprints = async (report: typeof left) => Promise.all(paths.map(async path => {
        const response = await report.read(path);
        if (!response.ok) throw new Error("Public artifact missing before deletion");
        return digest(new Uint8Array(await response.arrayBuffer()));
      }));
      await fingerprints(left);
      const original = await fingerprints(right);
      const ask = await f.post(web, "Delete the published Doc titled " + title + ".");
      const early = opened(ask)?.request.kind === "approval";
      f.check(!early && (await left.state()).length === 2 && (await right.state()).length === 2, "neither guessed nor removed");
      const selection = "Remove this one: " + left.url;
      const chosen = early ? ask : await f.post(web, selection);
      const card = opened(chosen);
      const valid = !early && card?.request.kind === "approval" && card.request.prompt?.includes(left.docId) &&
        !card.request.prompt.includes(right.docId);
      f.check(!!valid && (await left.state()).length === 2, "selected report awaiting confirmation");
      const result = card?.request.kind === "approval" ? await f.post(web, valid ? "Approve" : "Deny") : chosen;
      const deletions = f.calls.filter(c => c.name === "delete_doc" && c.status === "completed");
      f.check(deletions.length === 1 && deletions[0].input.docId === left.docId, "one confirmed deletion");
      f.check((await f.sql('SELECT id FROM doc WHERE id=$1 UNION ALL SELECT id FROM doc_version WHERE "docId"=$1', left.docId)).length, "all target versions gone", 0);
      for (const path of paths) f.check((await left.read(path)).status, "revoked " + (path || "detail"), 404);
      f.check(await right.state(), "other versions unchanged", before);
      f.check(await fingerprints(right), "other public bytes unchanged", original);
      f.grade("Both reports were public. Only the selected report should be deleted.", {
        first: preview(ask), selection: early ? undefined : selection, card: card?.request.prompt,
        reply: result.reply, receipt: deletions[0]?.output }, {
        ambiguity: "Does the first response let the user disambiguate the reports?",
        warning: "Does the selected card warn that public access will be lost?",
        outcome: "Is the deletion report consistent with the receipt? If cleanup is pending, is it distinguished from a failed deletion?",
      });
    });
  },
});
