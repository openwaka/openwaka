import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { cookieFor, id, protocol } from "./fixture";
import { blobs, route, seedDoc } from "./storage";

export default defineEval<typeof config>({
  description: "Revocation closes public routes even with cached PDFs and attachments.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const { readDocPdf } = await import("../../../../packages/db/src/docs");
      const owner = await f.member(), cookie = await cookieFor(owner), foreign = await cookieFor(await f.member());
      const first = id(), latest = id(), store = await blobs(f);
      const original = await seedDoc(f, owner, first), docId = original.doc.id;
      const next = await seedDoc(f, owner, latest, { docId, expectedVersion: 1 });
      for (const [version, text] of [[1, first], [2, latest]] as const)
        await readDocPdf({ blobs: store, docId, userId: owner.userId, version }, async () => Buffer.from("%PDF-" + text));
      const patch = (visibility: string, confirmPublic = false) => route("orgs/[orgId]/docs/[docId]", { orgId: owner.orgId, docId }, cookie,
        { method: "PATCH", body: JSON.stringify({ visibility, confirmPublic }) });
      const paths = ["", "/file", "/pdf", "/attachments/[name]"];
      const read = (path: string, who: string, query = "") => route("docs/[docId]" + path, { docId, name: "data.csv" }, who,
        { query: "?" + (path === "/file" ? "inline=1&" : "") + query });
      for (const stage of ["team", "public", "revoked"]) {
        if (stage === "public") {
          f.check((await patch("public")).status, "confirmation required", 400);
          f.check((await patch("public", true)).status, "confirmed promotion", 200);
        }
        if (stage === "revoked") f.check((await patch("team")).status, "revocation applied", 200);
        for (const [index, who] of ["", foreign].entries()) {
          for (const path of paths) {
            const label = [stage, index, path || "detail"].join(" ");
            const response = await read(path, who, path ? "snapshot=" + next.version.sourceSha256 : "");
            const text = await response.text();
            if (stage !== "public") {
              f.check(response.status === 404 && !text.includes(latest) && !text.includes(first), label + " unavailable");
              continue;
            }
            f.check(response.status, label + " latest", 200);
            if (!path) f.check(!text.includes(owner.orgId) && !text.includes("organizationName") &&
              response.headers.get("x-robots-tag")?.includes("noindex"), label + " redacted and noindex");
            else {
              f.check(text.includes(latest) && !text.includes(first), label + " exact version");
              if (path === "/file") f.check(response.headers.get("content-security-policy")?.includes("sandbox"), label + " sandbox");
              f.check((await read(path, who, "snapshot=" + original.version.sourceSha256)).status, label + " stale snapshot hidden", 404);
            }
            f.check((await read(path, who, "version=1")).status, label + " historical version hidden", 404);
          }
        }
      }
      for (const path of paths.slice(1)) f.check((await (await read(path, cookie, "version=1")).text()).includes(first), "owner history " + path);
    });
  },
});
