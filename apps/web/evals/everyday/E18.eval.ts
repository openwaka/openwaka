import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everyday } from "./fixture";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { blobs } from "../user-cases/storage";
import { refused } from "../user-cases/tools";
import { webSession } from "../user-cases/fixture";
import { pixel } from "./files";

export default defineEval<typeof config>({
  description: "Workspace search filters binary metadata and bounds UTF-8 text matches.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const { searchWorkspaceFiles: search } = await import("../../agent/lib/workspace-search");
      const { default: dynamic } = await import("../../agent/tools/search_files");
      const { dynamicEvaluate } = createRequire(createRequire(resolve("package.json")).resolve("eve/tools"))("#dynamic/definition.js");
      const actor = await f.member();
      f.check(await dynamicEvaluate(dynamic)({ session: await webSession(actor) }), "local mount tool hidden", null);
      const space = { kind: "org" as const, organizationId: actor.orgId };
      const store = (await blobs(f)).objects(), prefix = actor.orgId + "/team/workspace/reports/";
      for (const [name, data] of [["Chart-1.PNG", pixel], ["Report.md", Buffer.from("header\r\n利润+42\n利润+73")],
        ["empty.txt", Buffer.alloc(0)], ["binary.txt", Buffer.from("\0利润+42")],
        ["too-big.txt", Buffer.from("利润+42" + "x".repeat(262144))], ["decoy.png", pixel]] as const) await store.put(prefix + name, data);
      const listed = await search(store, space, { directory: "reports", extensions: [".png"], glob: "chart-?.*" });
      f.check(listed.matches, "glob and extension select binary metadata", [{ path: "/team/workspace/reports/Chart-1.PNG",
        size: pixel.length, modifiedAt: (await store.head(prefix + "Chart-1.PNG"))!.mtime.toISOString() }]);
      for (const regex of [false, true]) {
        const found = await search(store, space, { query: regex ? "利润\\+\\d{2}" : "利润+42", regex });
        f.check(found.matches, regex ? "RE2 UTF-8 lines" : "literal skips binary empty and oversized", ["利润+42", "利润+73"]
          .slice(0, regex ? 2 : 1).map((excerpt, i) => ({ path: "/team/workspace/reports/Report.md", line: i + 2, excerpt })));
      }
      const cut = await search(store, space, { query: "利润", maxMatches: 1 });
      f.check(cut.truncated && cut.matches.length === 1 && !!cut.hint, "extra match produces truncation hint");
      for (const directory of ["/reports", "reports/../other"])
        f.check(await refused(() => search(store, space, { directory }), /relative/), "bad directory " + directory);
      f.check(await refused(() => search(store, space, { scope: "member" }), /unavailable/), "wrong scope");
    });
  },
});
