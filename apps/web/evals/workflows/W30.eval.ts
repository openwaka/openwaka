import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { webSession } from "../user-cases/fixture";
import { blobs, seedDoc, route } from "../user-cases/storage";
import { refused, tool } from "../user-cases/tools";

export default defineEval<typeof config>({
  description: "Ambiguous titles require clarification and explicit links deliver the latest revision.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const { readDocPdf } = await import("../../../../packages/db/src/docs");
      const { exportDocPdfTool } = await import("../../agent/tools/docs");
      const user = await f.member(), session = await webSession(user), web = await f.web(user), store = await blobs(f);
      const title = "Q4 Report", { doc: { id: docId } } = await seedDoc(f, user, "Initial", { title });
      await seedDoc(f, user, "Different", { title: title + " Draft" });
      const deliver = (doc: string) => tool(f, session, exportDocPdfTool(() => store, async input =>
        readDocPdf(input, async () => { throw new Error("Expected cached test rendering"); })), { doc }).execute();
      f.check(await refused(() => deliver(title), /more than one.*which/i), "exact and longer title require disambiguation");
      f.check(await refused(() => seedDoc(f, user, "Invalid", { title: "Bad\nTitle" }), /invalid_doc/), "newline refused before rendering");
      const long = "研究".repeat(80) + "/Q4\\Final";
      const other = await seedDoc(f, user, "Unicode", { title: long });
      for (const [revision, content] of [[2, "Paid 42"], [3, "Paid 73"], [1, "Unicode"]] as const) {
        const key = revision === 1 ? other.doc.id : docId;
        if (revision > 1) await seedDoc(f, user, content, { docId, expectedVersion: revision - 1 });
        // Fill the actual version cache from the published snapshot, without launching a PDF browser.
        await readDocPdf({ docId: key, userId: user.userId, blobs: store }, async html =>
          Buffer.from("%PDF-1.4\n" + Buffer.from(html).toString().replace(/<[^>]+>/g, "") + "\n%%EOF"));
        const result = await deliver("/p/" + key), url = new URL(String(result.url));
        const response = await route("docs/[docId]/pdf", { docId: key }, web.cookie, { query: url.search });
        const expected = revision === 1 ? "研究".repeat(80) + "_Q4_Final" : title;
        f.check(result.version === revision && result.filename === expected + "-v" + revision + ".pdf", "filename and revision " + revision);
        f.check(url.pathname === "/api/docs/" + key + "/pdf" && url.search === "?version=" + revision && response.ok &&
          await response.text() === "%PDF-1.4\n" + content + "\n%%EOF", "member download bytes " + revision);
      }
    });
  },
});
