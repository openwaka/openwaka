import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { contains } from "../user-cases/fixture";
import { blobs, upload } from "../user-cases/storage";
import { nodes } from "../slack/assertions";
import type { Options } from "../slack/fixture";
import { everyday, room, turn } from "./fixture";

export default defineEval<typeof config>({
  description: "Only enabled slash commands in the current addressed message expand.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const { applySkillCommand } = await import("../../agent/lib/skill-command");
      const store = (await blobs(f)).objects(), name = "dispatch-report";
      const seed = async (org: string) => {
        const dir = org + "/team/skills/" + name + "/";
        await store.put(dir + "SKILL.md", Buffer.from("---\nname: " + name + "\ndescription: Dispatch summary\n---\nHighlight delays."));
        return dir;
      };
      const command = "/" + name, expanded = "First load the";
      const web = await f.web(await f.member());
      await seed(web.actor.orgId);
      const bytes = Buffer.from("site,total\nPort,19");
      const uploadResponse = await upload(web, bytes);
      const file = { type: "file", ...await uploadResponse.json() };
      const flow = await turn(web, [], command + " today", [file]);
      const parts = flow.observed.events.flatMap(e => e.type === "delivery.consumed" ? e.data.parts ?? [] : []);
      f.check(contains(parts, expanded) && contains(parts, "eve__skill") && contains(parts, "today") &&
        nodes(parts).some(p => p.kind === "file" && p.filename === "sample.csv" && p.size === bytes.length && p.mediaType === "text/csv"), "Web admission retains multipart attachment");
      const attachment = { type: "file" as const, mediaType: "text/plain", data: new URL("https://example.test/brief.txt") };
      for (const platform of ["web", "whatsapp", "telegram", "imessage"] as const) {
        const mapped = await applySkillCommand([{ type: "text", text: command + " today" }, attachment], web.actor.orgId, platform);
        f.check(typeof mapped !== "string" && mapped[1] === attachment && contains(mapped[0], expanded) &&
          contains(mapped[0], "today"), platform + " text-first multipart");
      }
      await room(f, async s => {
        const dir = await seed(s.org);
        const text = async (message: string, expected: boolean, label: string, options: Options) => {
          const result = await s.turn(message, options);
          const current = result.observed.events.flatMap(e => e.type === "delivery.consumed" ? e.data.parts ?? [] : []);
          const body = JSON.stringify(current).split("<slack_message>").at(-1)!;
          f.check(body.includes(expanded) === expected && body.includes(expected ? "eve__skill" : message) &&
            body.includes(label), label + " current Slack content");
          return result;
        };
        const dm = { channel: s.rooms.dm }, mention = "<@" + s.users.bot + "> ";
        await text(command + " bare", false, "bare", dm);
        await text(mention + command + " addressed", true, "addressed", dm);
        await text("<@" + s.users.bob + "> " + command + " wrong", false, "wrong", dm);
        const first = await text(command + " launch", true, "launch", {});
        await text(command + " follow", false, "follow", { thread: first.root, follow: true });
        await store.put(dir + ".disabled", Buffer.alloc(0));
        await text(command + " disabled", false, "disabled", {});
        await text("/missing unavailable", false, "unavailable", {});
      });
      const envelope = (body: string) => "<slack_message>\n<bot>\nid: U123\n</bot>\n<content>\n" + body + "\n</content>\n</slack_message>";
      const prior = envelope("<@U123> " + command + " prior") + "\n";
      const output = await applySkillCommand(prior + envelope("<@U123> " + command + " current"), web.actor.orgId, "slack");
      f.check(typeof output === "string" && output.startsWith(prior) && output.slice(prior.length).includes(expanded),
        "prior addressed command unchanged");
    });
  },
});
