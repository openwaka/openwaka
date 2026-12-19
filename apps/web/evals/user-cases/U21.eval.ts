import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { id, protocol } from "./fixture";
import { telegram } from "./telegram";
import { until } from "../slack/observe";

export default defineEval<typeof config>({
  description: "Telegram moves and same-member re-links isolate history and callbacks.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const actor = await f.member(), next = await f.member(), tg = await telegram(f, actor);
      f.check(await tg.send(f.key, {}, id()), "wrong secret", 401);
      await tg.send(f.key, { from: { ...tg.from, is_bot: true } });
      await tg.send(f.key, { chat: { ...tg.chat, type: "group" } });
      f.check(f.models.length, "ignored senders", 0);
      const original = id(), moved = id();
      const { msg, controls, box } = await tg.keyboard(original);
      await tg.click(controls.send, msg, tg.sender + 1);
      f.check(f.models.length === 1 && !box.attempts().length, "private intake only");
      for (const command of ["cancel", "confirm"]) {
        await tg.send("/start " + await tg.code(next));
        await tg.send("/" + command + "_move");
        const link = await tg.link();
        f.check(command === "cancel" ? link?.memberId === actor.memberId && +link.boundAt === +tg.current.boundAt :
          link?.memberId === next.memberId, command + " binding");
      }
      const changed = await tg.link();
      for (const [index, marker] of [moved, id()].entries()) {
        if (index) {
          await tg.unlink();
          await tg.send("/start " + await tg.code(next));
          const fresh = await tg.link();
          f.check(fresh?.memberId === next.memberId && +fresh.boundAt !== +changed!.boundAt, "fresh address for same member");
        }
        await tg.click(controls.send, msg);
        f.check(f.models.length === index + 1 && !box.attempts().length, "old callback and commands inert " + index);
        const update = tg.sender + 100 + index;
        await tg.send(f.key + " " + marker, {}, undefined, update);
        await until("private turn", async () => f.models.length >= index + 2, f.signal);
        await tg.send(f.key + " " + marker, {}, undefined, update);
        const prompt = f.models.at(-1)!;
        f.check(f.models.length === index + 2 && prompt.includes(marker) && !prompt.includes(original) &&
          (!index || !prompt.includes(moved)), "fresh history and deduplicated update " + index);
      }
      f.check(box.attempts().length, "no inherited approval", 0);
    });
  },
});
