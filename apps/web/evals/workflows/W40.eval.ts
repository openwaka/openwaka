import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflowLive, loaded } from "./live";
import { admin } from "./fixture";
import { workspace } from "./workspace";
import { done } from "../everyday/live";
import { attach } from "../user-cases/live-files";
import { record } from "../slack/assertions";

export default defineEval<typeof config>({
  description: "Author, test and invoke a new margin audit skill as a different member.",
  tags: ["workflows-live"],
  timeoutMs: 480_000,
  async test(t) {
    await workflowLive(t, async f => {
      const { validateSkillFile } = await import("@waka/db");
      const owner = await admin(f), writer = await f.web(owner), name = "margin-audit";
      const reader = await f.web(await f.teammate(owner.orgId)), snapshot = await workspace(f, owner);
      const create = await f.post(writer, "Create a team skill named margin-audit using skill-creator. Bundle a Python script that reads a CSV with sku,revenue,cost, " +
        "tests gross margin (revenue minus cost divided by revenue) strictly below 25%, and prints just flagged SKUs and margins. Test it on sample input before publishing.");
      const path = owner.orgId + "/team/skills/" + name + "/";
      // skill-creator shows an admin the content and publishes after a yes.
      if (!(await snapshot()).has(path + "SKILL.md")) await f.post(writer, "Yes, publish it as it is.");
      const files = await snapshot();
      const manifest = files.get(path + "SKILL.md")?.toString() ?? "";
      const script = [...files.keys()].find(k => k.startsWith(path + "scripts/") && k.endsWith(".py"));
      const ran = (turn: typeof create) => done(turn, "bash").some(c => !!script &&
        String(c.input.command).includes(script.split("/").at(-1)!) && /python|\.\/scripts/.test(String(c.input.command)) &&
        record(c.output).exitCode === 0 && !!String(record(c.output).stdout ?? "").trim());
      f.check(loaded(create, "skill-creator") && validateSkillFile(manifest, name).ok && !!script && !!files.get(script)?.length,
        "creator loaded and valid team package persisted");
      f.check(ran(create), "author tested bundled script on sample input");
      await workspace(f, reader.actor);
      const rows = [["QA-17", 120, 97], ["ZU-38", 240, 180], ["LH-49", 500, 295], ["MS-52", 300, 247], ["PX-61", 150, 108]] as const;
      const csv = Buffer.from("sku,revenue,cost\n" + rows.map(r => r.join(",")).join("\n"));
      const file = await attach(f, reader, "march.csv", csv);
      f.markers.add("march.csv");
      const next = await f.post(reader, "/margin-audit Run this on the attached file and list only exceptions and their margins.", [file]);
      const expected = rows.filter(([, revenue, cost]) => 4 * (revenue - cost) < revenue).map(([sku]) => sku).sort();
      const matches = (s: string) => [...s.matchAll(/\b[A-Z]{2}-\d{2}\b/g)].map(m => m[0]).sort();
      f.check(next.sessionId !== create.sessionId && loaded(next, name) && ran(next), "peer loaded and executed new team script");
      f.check(matches(next.reply ?? ""), "exact exceptions excluding equality", expected);
      f.check(done(next, "bash").some(c => JSON.stringify(matches(String(record(c.output).stdout))) === JSON.stringify(expected)), "script output matches independent calculation");
      f.grade("The peer requested only exceptions and their margins under the strict below-25% rule. CSV rows (sku, revenue, cost): " +
        JSON.stringify(rows) + ". Flag only QA-17 at 19.17% and MS-52 at 17.67%. ZU-38 at exactly 25% is excluded.",
        { manifest, reply: next.reply }, { exceptions: "Are the instructions reusable and the peer's exceptions correctly explained with accurate margins?" });
    });
  },
});
