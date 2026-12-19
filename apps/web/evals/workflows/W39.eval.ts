import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { api, turn } from "../everyday/fixture";
import { blobs } from "../user-cases/storage";
import { admin } from "./fixture";
import { collect } from "./collector";
import { atLimit, keys } from "./limits";

export default defineEval<typeof config>({
  description: "Team skill edits, quota denial and recovery preserve content and count actual usage.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const { applySkillCommand } = await import("../../agent/lib/skill-command");
      const owner = await admin(f), web = await f.web(owner), peer = await f.web(await f.teammate(owner.orgId, "admin"));
      const name = "order-rollup", store = (await blobs(f)).objects(), prefix = owner.orgId + "/team/";
      const folder = prefix + "skills/" + name + "/", file = "skills/[name]/file", query = "?path=SKILL.md";
      const source = "---\nname: " + name + "\ndescription: Summarize orders\n---\nCompute totals.\n";
      await store.put(folder + "SKILL.md", Buffer.from(source));
      await store.put(prefix + "workspace/spare.txt", Buffer.from("reserve"));
      const read = (caller = web) => api(caller, file, "GET", undefined, { name }, query);
      const edit = (caller: typeof web, content: string, etag: string | null) =>
        api(caller, file, "PUT", { content, etag }, { name }, query);
      const etag = (await read()).headers.get("etag"), stale = (await read(peer)).headers.get("etag");
      const edited = source + "Include fees.";
      f.check(!!etag && stale === etag && (await edit(web, edited, etag)).ok, "first editor saves");
      f.check((await edit(peer, source, stale)).status, "second editor must refresh", 409);
      const toggle = (enabled: boolean) => api(web, "skills/[name]", "PATCH", { enabled }, { name });
      const available = async () => JSON.stringify(await applySkillCommand("/" + name + " today", owner.orgId, "web")).includes("eve__skill");
      const paths = await keys(f, prefix);
      f.check(await available() && !paths.includes(folder + ".disabled"), "valid package starts enabled");
      await collect(f, async (sink, flush) => {
        const tight = await atLimit(paths.length, () => toggle(false));
        f.t.log(JSON.stringify({ capacity: tight.status, uncaught: tight.body.uncaught }));
        f.check(tight.status === 413 && tight.body.error === "path_limit_exceeded", "disable at path limit returns typed 413");
        await flush();
        f.check(await available() && !sink.events.some(e => e.event === "waka_skill_state_changed"), "failure retains state without conversion");
        await store.deleteMany([prefix + "workspace/spare.txt"]);
        const retry = await atLimit(paths.length, () => toggle(false));
        f.check(retry.status === 200 && !await available(), "one freed path permits disable");
        f.check((await toggle(true)).ok && await available() && await (await read()).text() === edited, "enable preserves edited contents");
        for (const [index, prompt] of ["/" + name + " now", "Compute a total"].entries()) {
          const load = { toolName: "eve__skill", input: { name } };
          const flow = await turn(web, [[load], [load]], prompt);
          const events = flow.observed.events;
          const requests = events.flatMap(e => e.type === "call.requested" && e.data.capability.kind === "skill" &&
            e.data.capability.name === name ? [e.data.callId] : []);
          f.check(flow.observed.status === "completed" && requests.length === 2 && requests.every(callId =>
            events.some(e => e.type === "call.settled" && e.data.callId === callId && e.data.outcome === "completed")),
            "successful skill load " + index);
        }
        await flush();
        const uses = sink.events.filter(e => e.event === "waka_skill_used");
        f.check(uses.map(e => [e.properties.source_kind, e.properties.invocation_mode]), "one use per turn",
          [["team", "command_instruction"], ["team", "other"]]);
        f.check(!JSON.stringify(uses).includes(name), "no skill name in events");
      });
    });
  },
});
