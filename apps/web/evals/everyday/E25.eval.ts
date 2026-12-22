import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { contains, webSession } from "../user-cases/fixture";
import { tool } from "../user-cases/tools";
import { seedDoc, blobs, route } from "../user-cases/storage";
import { everyday, api } from "./fixture";

export default defineEval<typeof config>({
  description: "Restore a shared report and export either the linked revision or latest PDF.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const { readDocSource, readDocPdf } = await import("../../../../packages/db/src/docs");
      const { exportDocPdfTool } = await import("../../agent/tools/docs");
      const user = await f.member(), web = await f.web(user), store = await blobs(f);
      const v1 = await seedDoc(f, user, "First", { title: "Roster" }), docId = v1.doc.id;
      await seedDoc(f, user, "Second", { docId, expectedVersion: 1 });
      const path = "docs/[docId]", params = { docId };
      const patch = (data: object) => api(web, path, "PATCH", data, params);
      const restore = (expectedVersion: number, confirmRestore = false) =>
        api(web, path + "/restore", "POST", { version: 1, expectedVersion, confirmRestore }, params);
      const title = "Crew/Staff";
      const search = await api(web, "docs", "GET", undefined, {}, "?query=Roster");
      f.check(search.ok && contains(await search.json(), docId), "title search");
      f.check((await patch({ title })).ok, "rename");
      f.check((await patch({ visibility: "public" })).status, "public consent required", 400);
      f.check((await patch({ visibility: "public", confirmPublic: true })).ok, "confirmed sharing");
      f.check((await restore(2)).status, "restore consent required", 400);
      f.check((await restore(1, true)).status, "stale restore rejected", 409);
      const restored = await restore(2, true);
      f.check(restored.ok && (await restored.json()).version === 3, "restore creates v3");
      const history = await (await api(web, path, "GET", undefined, params)).json();
      f.check(history.items.map((r: { number: number }) => r.number), "complete history", [3, 2, 1]);
      const input = { docId, userId: user.userId, blobs: store };
      const pdf = (n: number) => Buffer.from("%PDF-1.4\nRevision " + n + "\n%%EOF");
      for (const version of [1, 2, 3]) {
        const snap = await readDocSource({ ...input, version });
        f.check(Buffer.from(snap.source).toString(), "stored source " + version, version === 2 ? "Second" : "First");
        await readDocPdf({ ...input, version }, async () => pdf(version));
      }
      const session = await webSession(user);
      for (const [doc, expected] of [["/p/" + docId + "?version=1", 1], ["/docs/" + docId, 3], [docId, 3], [title, 3]] as const) {
        const result = await tool(f, session, exportDocPdfTool(), { doc }).execute();
        const url = new URL(String(result.url));
        const response = await route("docs/[docId]/pdf", params, web.cookie, { query: url.search });
        f.check(result.version === expected && result.filename === "Crew_Staff-v" + expected + ".pdf" &&
          url.searchParams.get("version") === String(expected) && response.ok && Buffer.from(await response.arrayBuffer()).equals(pdf(expected)),
          "cached PDF selection " + (doc === docId ? "UUID" : doc.split("/")[1] ?? "title"));
      }
      f.check((await route(path, params, web.cookie, { query: "?version=01" })).status, "bad version", 400);
      for (const query of ["?offset=-2", "?limit=9x"])
        f.check((await api(web, "docs", "GET", undefined, {}, query)).status, "bad pagination " + query, 400);
    });
  },
});
