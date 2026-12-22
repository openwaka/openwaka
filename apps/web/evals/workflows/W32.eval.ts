import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { blobs } from "../user-cases/storage";
import { refused } from "../user-cases/tools";

export default defineEval<typeof config>({
  description: "Narrow search recovers a multilingual match at the exact byte budget in either mount.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const { searchWorkspaceFiles: search } = await import("../../agent/lib/workspace-search");
      const { orgId, userId } = await f.member(), space = { kind: "user" as const, organizationId: orgId, userId };
      const store = (await blobs(f)).objects(), file = "退换货-relatório.md";
      for (const scope of ["team", "member"] as const) {
        const mount = orgId + (scope === "team" ? "/team" : "/member/" + userId) + "/workspace/";
        const excerpt = "Gebühren " + (scope === "team" ? "13" : "79");
        const bytes = Buffer.from("表\r\n" + excerpt), maxBytes = bytes.length;
        await store.put(mount + "00.md", Buffer.alloc(maxBytes, "x"));
        await store.put(mount + "reports/" + file, bytes);
        const input = { scope, query: "Gebühren", maxBytes };
        const wide = await search(store, space, input);
        f.check(wide.truncated && !!wide.hint && wide.scannedBytes === maxBytes && wide.scannedFiles === 1 &&
          !wide.matches.length, scope + " competing file consumes budget");
        const narrow = { ...input, directory: "reports", glob: "*-relatório.MD" };
        const exact = await search(store, space, narrow);
        f.check(exact.matches, scope + " distinct scoped result",
          [{ path: "/" + scope + "/workspace/reports/" + file, line: 2, excerpt }]);
        f.check(!exact.truncated && !exact.hint && exact.scannedBytes === maxBytes && exact.scannedFiles === 1, scope + " exact byte fit");
        const less = await search(store, space, { ...narrow, maxBytes: maxBytes - 1 });
        f.check(less.truncated && !!less.hint && less.scannedBytes === 0 && !less.matches.length, scope + " one byte short");
        f.check(await refused(() => search(store, space, { ...input, directory: "../other" }), /relative/), scope + " traversal rejected");
      }
    });
  },
});
