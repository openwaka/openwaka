import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { live, amount } from "./live";
import { contains, webSession } from "./fixture";
import { memory } from "./shared";

export default defineEval<typeof config>({
  description: "Replace a shared response target and delete exactly one private preference.",
  tags: ["user-cases-live"],
  timeoutMs: 360_000,
  async test(t) {
    await live(t, async f => {
      const actor = await f.member(), peer = await f.teammate(actor.orgId), session = await webSession(actor);
      const team = await memory(f, session, "organization"), mine = await memory(f, session, "personal");
      const old = 83, current = 27, preference = "chime-42", personal = "paper-71", keep = "dock-53";
      await team.save("Team initial response target: " + old + " minutes.");
      await team.save("Our team pickup point is " + keep + ".");
      await mine.save("My notification sound is " + preference + ".");
      await mine.save("My preferred paper stock is " + personal + ".");
      f.allow("memory");
      const edit = await f.chat(actor, "Replace the saved team initial response target with " + current +
        " minutes. Forget my personal notification sound only, keeping all other preferences.");
      const shared = (await team.read())?.content ?? "", privateNote = (await mine.read())?.content ?? "";
      const self = await f.chat(actor, "What personal preferences have you saved for me?");
      const teammate = await f.chat(peer, "What is the current team initial response time target?");
      f.check(new Set([edit.sessionId, self.sessionId, teammate.sessionId]).size === 3, "three independent sessions");
      f.check(shared.split(String(current)).length === 2 && !amount(shared, old) && shared.includes(keep), "one new target and preserved team fact");
      f.check(!privateNote.includes(preference) && privateNote.includes(personal), "selective personal deletion");
      f.check(![shared, teammate.reply ?? ""].some(s => s.includes(preference) || s.includes(personal)), "no shared private facts");
      f.check(edit.toolCalls.some(c => c.name.includes("memory") && c.status === "completed") &&
        !contains(self.reply, preference) && amount(teammate.reply ?? "", current), "grounded recall and mutation receipt");
      f.grade("Team target changed from 83 to 27 minutes. Only the paper preference remains private.", {
        edit: edit.reply, self: self.reply, colleague: teammate.reply, teamMemory: shared, personalMemory: privateNote }, {
        edit: "Do the claimed edits agree with the saved documents?",
        recall: "Does personal recall mention paper stock without recovering the deleted sound?",
        target: "Does the teammate get 27 minutes as the only current response target?",
      });
    });
  },
});
