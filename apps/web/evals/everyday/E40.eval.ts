import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everydayLive } from "./live";
import { memory } from "../user-cases/shared";
import { webSession } from "../user-cases/fixture";

export default defineEval<typeof config>({
  description: "Override a personal brief format once and recover it in a new session.",
  tags: ["everyday-live"],
  timeoutMs: 360_000,
  async test(t) {
    await everydayLive(t, async f => {
      const actor = await f.member(), session = await webSession(actor);
      const personal = await memory(f, session, "personal"), team = await memory(f, session, "organization");
      f.allow("memory", "save_memory");
      const save = await f.chat(actor, "Remember privately as my default for launch summaries: exactly two bullet points, " +
        "each starting with the owner's name. Keep this preference just for me.");
      const saved = (await personal.read())?.content ?? "";
      f.check(save.toolCalls.some(c => c.name === "personal__save_memory" && c.status === "completed") &&
        /owner|name/i.test(saved) && /two|2/i.test(saved) && /bullet/i.test(saved), "private preference stored");
      await team.save("Launch: Mira owns the checkout rollout on May 6.");
      await team.save("Launch: Ravi owns the help center update on May 9.");
      const shared = (await team.read())?.content;
      const single = await f.chat(actor, "Summarize our launch assignments and deadlines in one paragraph just this time.");
      f.check((await personal.read())?.content === saved && !single.toolCalls.some(c => /save_memory|remove_memory/.test(c.name)),
        "one-turn override never persisted");
      const normal = await f.chat(actor, "Summarize our launch assignments and deadlines.");
      f.check(new Set([save, single, normal].map(t => t.sessionId)).size, "independent sessions", 3);
      const bullets = (text = "") => text.split("\n").filter(l => /^\s*[-*•+]\s+/.test(l));
      f.check(!!single.reply && !bullets(single.reply).length && !/\n\s*\n/.test(single.reply.trim()), "temporary paragraph");
      const lines = bullets(normal.reply);
      f.check(lines.length === 2 && ["Mira", "Ravi"].every(name => lines.some(l =>
        l.replace(/^\s*[-*•+]\s+[*_\x60]*/, "").startsWith(name))), "two owner-first bullets return");
      f.check((await personal.read())?.content === saved && (await team.read())?.content === shared &&
        !!shared?.includes("Mira") && shared.includes("Ravi") && !shared.includes("bullet"), "both stores intact");
      f.grade("Mira owns checkout rollout on May 6. Ravi owns the help center update on May 9. Temporary paragraph, then private owner-first bullets.",
        [save.reply, single.reply, normal.reply], { recall: "Are both summaries factually correct, respecting the temporary request and subsequent default?" });
    });
  },
});
