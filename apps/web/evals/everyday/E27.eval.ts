import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everydayLive, done } from "./live";
import { report } from "./live-docs";
import { seedDoc } from "../user-cases/storage";
import { record } from "../slack/assertions";
import { contains } from "../user-cases/fixture";

export default defineEval<typeof config>({
  description: "Restore one historical clause while retaining later ownership and date decisions.",
  tags: ["everyday-live"],
  timeoutMs: 360_000,
  async test(t) {
    await everydayLive(t, async f => {
      const web = await f.web(await f.member());
      const clause = "Day 3: Pair with a mentor for a support shift.";
      const attachment = "step,days\nOrientation,1\n";
      const first = await seedDoc(f, web.actor, "# Onboarding\n\nOwner: Felix\n\nStart: 2027-01-05\n\n" + clause,
        { title: "Onboarding guide", attachment });
      const docId = first.doc.id;
      await seedDoc(f, web.actor, "# Onboarding\n\nOwner: Talia\n\nStart: 2027-02-16\n\nDay 4: Review the escalation map.",
        { docId, expectedVersion: 1, attachment });
      f.allow("publish_doc");
      const turn = await f.post(web, "In our Onboarding guide Doc, bring back only the Day 3 clause from version 1, verbatim. " +
        "Keep all later decisions including the owner, start date and Day 4. Update the same Doc and send its link.");
      const { source } = await report(f, web, 3, docId);
      const write = done(turn, "publish_doc")[0];
      for (const [v, marker] of [[1, clause], [2, "Day 4: Review the escalation map."]] as const) {
        const read = done(turn, "read_doc").find(c => c.input.docId === docId && record(c.output).version === v);
        const path = record(read?.output).path;
        // A shell can change directory and glob both drafts in one command.
        // Require the version's actual text or a direct read of its returned path.
        f.check(typeof path === "string" && turn.toolCalls.some((c, i) => i > turn.toolCalls.indexOf(read!) &&
          i < turn.toolCalls.indexOf(write) && c.status === "completed" &&
          (c.name === "read_file" && contains(c.input, path) ||
           c.name === "bash" && record(c.output).exitCode === 0 && contains(record(c.output).stdout, marker))),
          "inspected draft v" + v + " before merge");
      }
      f.check(write?.input.docId === docId && write.input.expectedVersion === 2, "published against v2");
      f.check(source.includes(clause) && source.includes("Talia") && source.includes("2027-02-16") &&
        source.includes("escalation map") && !/Felix|2027-01-05/.test(source), "preserved decisions and restored one clause");
      f.grade(clause + " was deleted. v2 changed owner to Talia and start to 2027-02-16 and added a Day 4 escalation map review.",
        { source, reply: turn.reply }, { merge: "Is the updated guide coherent, selectively merging Day 3 without a rollback?" });
    });
  },
});
