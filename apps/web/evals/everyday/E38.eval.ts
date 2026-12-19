import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everydayLive } from "./live";
import { report } from "./live-docs";
import { blobs } from "../user-cases/storage";

export default defineEval<typeof config>({
  description: "Follow an English team skill and publish its default brief in Simplified Chinese.",
  tags: ["everyday-live"],
  timeoutMs: 360_000,
  async test(t) {
    await everydayLive(t, async f => {
      const web = await f.web(await f.member()), name = "weekly-brief";
      const skill = "---\nname: weekly-brief\ndescription: Prepare our weekly operating brief.\n---\n" +
        "Publish a team-only Doc by default and return the reader link. Use exactly three sections with headings " +
        "Results, Risks and Next steps. Group the supplied facts by section and preserve the numbers.";
      await (await blobs(f)).objects().put(web.actor.orgId + "/team/skills/" + name + "/SKILL.md", Buffer.from(skill));
      f.allow("publish_doc");
      f.markers.add("客服等待时间缩短");
      const turn = await f.post(web, "/weekly-brief 本周客服等待时间缩短了30%，仍有12个工单逾期，下周一上线自动分派。请按团队惯例整理周报。");
      // Eve records a skill as its own capability, outside toolCalls.
      const load = turn.events.find(e => e.type === "call.requested" && e.data.capability.kind === "skill" &&
        e.data.capability.name === name);
      const publish = turn.events.findIndex(e => e.type === "call.requested" && e.data.capability.name === "publish_doc");
      f.check(load?.type === "call.requested" && turn.events.slice(0, publish).some(e => e.type === "call.settled" &&
        e.data.callId === load.data.callId && e.data.outcome === "completed" &&
        String(e.data.output).includes("Results, Risks and Next steps")) && publish > 0, "team skill loaded before output");
      const { source, found } = await report(f, web);
      const sections = source.split("\n").filter(line => /^#{1,6}\s/.test(line));
      if (sections.length === 4 && sections[0].startsWith("# ")) sections.shift();
      f.check(sections.length === 3 && sections.every(s => /[\u3400-\u9fff]/.test(s)), "three Chinese section headings");
      f.check(/30\s*[%％]/.test(source) && /12\s*个?工单|工单[^\n]*12/.test(source) &&
        /周一|星期一/.test(source) && /自动/.test(source), "all three updates in the Doc");
      f.check(!turn.interactions.length, "no unnecessary approval");
      f.grade("Waiting time down 30%, 12 overdue tickets, automatic assignment launching next Monday. The English skill asks for results, risks and next steps.",
        { title: found?.doc.title, source, reply: turn.reply }, {
          language: "Is every visible heading, the title and all prose including the reply in natural Simplified Chinese?",
          content: "Does the brief classify the three facts correctly without invented updates?",
        });
    });
  },
});
