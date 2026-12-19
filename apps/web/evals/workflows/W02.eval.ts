import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { telegram } from "../user-cases/telegram";
import { until } from "../slack/observe";

export default defineEval<typeof config>({
  description: "Telegram move commands honor bot addressing and absolute expiry across database time zones.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const { db } = await import("@waka/db");
      const clients = await Promise.all(Array.from({ length: db.$client.options.max }, () => db.$client.connect()));
      // Set all sessions of this isolated pool, including those used by the webhook transaction.
      async function zone(value: string, pool = clients) {
        try {
          for (const c of pool) await c.query("SELECT set_config('TimeZone',$1,false)", [value]);
        } finally { for (const c of pool) c.release(); }
      }
      f.script = () => "Ordinary message.";
      for (const suffix of ["@EvalBot", "@OtherBot"]) {
        for (const verb of ["confirm", "cancel"]) f.markers.add("/" + verb + "_move" + suffix);
      }
      for (const [i, tz] of ["Asia/Shanghai", "America/Los_Angeles"].entries()) {
        const connections = async () => Promise.all(Array.from({ length: clients.length }, () => db.$client.connect()));
        await zone(tz, i ? await connections() : clients);
        try {
          f.check((await db.$client.query("SHOW TIME ZONE")).rows[0].TimeZone === tz, tz + " database session");
          const actor = await f.member(), target = await f.member(), tg = await telegram(f, actor);
          const key = "rebind:telegram:" + tg.chatId;
          const pending = async () => (await f.sql("SELECT id FROM verification WHERE id=$1", key)).length;
          const reset = async () => {
            if (await pending()) await tg.send("/cancel_move");
            const current = (await tg.link())!.memberId;
            const destination = current === actor.memberId ? target : actor;
            await tg.send("/start " + await tg.code(destination));
            if (await pending() !== 1) throw new Error("No pending transfer");
            return { current, destination };
          };
          const send = async (text: string) => {
            const start = tg.calls("sendMessage").length;
            const status = await tg.send(text, { entities: [{ type: "bot_command", offset: 0, length: text.length }] });
            if (status !== 200) throw new Error("Telegram command intake");
            await until("command response", () => tg.calls("sendMessage").length > start, f.signal);
            return tg.calls("sendMessage").at(-1)!.input.text;
          };
          for (const action of ["cancel_move", "confirm_move", "cancel_move@EvalBot", "confirm_move@EvalBot", "confirm_move@OtherBot"]) {
            const { current, destination } = await reset(), before = f.models.length;
            const reply = await send("/" + action), foreign = action.endsWith("@OtherBot");
            const expected = !foreign && action.startsWith("confirm") ? destination.memberId : current;
            const label = tz + " " + action;
            f.check((await tg.link())?.memberId === expected, label + " binding");
            f.check(await pending(), label + " move state", Number(foreign));
            if (!foreign) f.check(f.models.length === before && !reply.includes("Ordinary"), label + " no model admission");
          }
          const { current } = await reset();
          await f.sql(`UPDATE verification SET "expiresAt"=(now() AT TIME ZONE 'UTC') - interval '1 minute' WHERE id=$1`, key);
          const expired = await send("/confirm_move"), absent = await send("/cancel_move");
          f.check((await tg.link())?.memberId === current && !await pending(), tz + " expired move inert");
          f.check(expired !== absent && /no .*move|nothing to cancel/i.test(absent), tz + " no-pending copy distinct from expiry");
        } finally { await zone("UTC", await connections()); }
      }
    });
  },
});
