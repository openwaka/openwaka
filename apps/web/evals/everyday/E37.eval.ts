import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everyday } from "./fixture";
import { id } from "../user-cases/fixture";
import { blobs } from "../user-cases/storage";
import { catalog } from "./connect";

export default defineEval<typeof config>({
  description: "Team skill shadowing, dependencies and concurrent managed preferences stay scoped.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const { availableSkills } = await import("../../agent/lib/skill-command");
      const { teamSkillPackages } = await import("../../agent/lib/team-skills");
      const { managedSkillNames, setManagedEnabled, disabledManagedSkills } = await import("../../lib/api/managed-skills");
      const actor = await f.member(), org = actor.orgId, storage = await blobs(f), store = storage.objects();
      const [name, a, b] = managedSkillNames, prefix = org + "/team/skills/";
      await store.put(prefix + name + "/SKILL.md", Buffer.from("---\nname: " + name +
        "\ndescription: Queue overview\nmetadata:\n  waka-connectors: gmail\n---\nReview account queues."));
      await store.put(prefix + name + "/assets/sample.csv", Buffer.from("site,count\nPort,12"));
      await store.put(prefix + "broken/SKILL.md", Buffer.from("invalid"));
      const all = await availableSkills(org, storage);
      f.check(all.team.length === 1 && all.team[0] === name && !all.managed.includes(name), "valid team skill shadows once");
      const packages = (external = false) => teamSkillPackages(storage, org, actor.userId, undefined, false, external);
      const initial = await packages();
      f.check(initial.length === 1 && Buffer.from(initial[0].files["assets/sample.csv"]).toString() === "site,count\nPort,12", "invalid skipped and supporting bytes retained");
      f.check(/needs gmail.*add it/.test(initial[0].content), "missing dependency");
      const save = (label: string) => catalog().saveCatalogApiKey({ organizationId: org, userId: actor.userId },
        "gmail", { apiKey: id(), scope: "personal", label });
      const first = await save("Mailbox");
      if (!first.ok) throw new Error(first.error);
      const set = (status: string) => f.sql('UPDATE connection SET status=$1,"updatedAt"=now() WHERE id=$2', status, first.connectionId);
      await set("expired");
      f.check(/gmail authorization expired/.test((await packages())[0].content), "expired dependency");
      await set("pending");
      f.check(/Finish reconnecting gmail/.test((await packages())[0].content), "reconnecting dependency");
      f.check((await save("Another mailbox")).ok && !/gmail/.test((await packages())[0].content), "active dependency wins");
      f.check(/not enabled for external Slack/.test((await packages(true))[0].content), "external guidance does not invite sign-in");
      const changes = await Promise.all([a, b].map(x => setManagedEnabled(store, org, x, false)));
      f.check(changes.every(Boolean) && (await disabledManagedSkills(store, org)).length === 2, "both toggles committed");
      f.check(await disabledManagedSkills(store, org), "preserved independent updates", [a, b].sort());
    });
  },
});
