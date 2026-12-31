import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { setTimeout as delay } from "node:timers/promises";
import { dispatch, envelope, signed } from "./events";
import { barrier, bounded } from "./observe";

export default defineEval<typeof config>({
  description: "Acknowledge a bot join before a stalled greeting and wave at human join messages.",
  tags: ["slack-protocol"],
  timeoutMs: 180_000,
  async test(t) {
    await fixture(t, "protocol", async f => {
      const { SLACK_GREETING } = await import("../../agent/lib/slack-follow");
      const join = (channel: string, inviter?: string) => envelope(f, { type: "member_joined_channel", user: f.users.bot, channel, inviter,
        channel_type: channel === f.rooms.private ? "G" : "C" });
      await f.account("linear", "team");
      await f.account("gmail", "alice");
      const gate = barrier(), channel = f.rooms.room, event = join(channel);
      let acknowledged = false;
      f.before = async op => { if (op === "chat.postMessage") await gate.hold(f.signal); };
      const start = Date.now();
      const sending = dispatch(t, f.setup.slack.tasks, signed(event), false, () => { acknowledged = true; });
      try {
        await bounded(gate.entered, "greeting request", f.signal);
        await delay(3000, undefined, { signal: f.signal });
        f.check(acknowledged, "G8 webhook acknowledged independently of slow greeting");
      } finally { gate.release(); f.before = undefined; }
      f.check((await sending).status, "join acknowledged", 200);
      t.log(JSON.stringify({ joinElapsedMs: Date.now() - start }));
      await f.send(event, true);
      const greeting = f.accepted[0];
      const connected = greeting?.text.split("Already connected for your team:")[1]?.split("—")[0] ?? "";
      f.check(f.accepted.length === 1 && /Linear/i.test(connected) && !/gmail/i.test(connected) &&
        !!await f.cache("follow", channel, greeting.ts), "one greeting, team inventory and follow");
      await f.sql('UPDATE organization SET "replyLanguage"=NULL WHERE id=$1', f.org);
      await f.sql('DELETE FROM connection WHERE "organizationId"=$1', f.org);
      await f.sql('UPDATE "user" SET locale=CASE WHEN id=$1 THEN \'zh\' ELSE \'de\' END WHERE id IN ($1,$2)', f.alice.user, f.bob.user);
      for (const locale of ["zh", "de", "en"] as const) {
        if (locale === "en") await f.sql('UPDATE "user" SET locale=NULL WHERE id=$1', f.bob.user);
        await f.send(join(f.rooms.private, locale === "zh" ? f.users.alice : undefined));
        f.check(f.accepted.at(-1)?.text, "Auto greeting " + locale + " without disabled accounts", SLACK_GREETING[locale].replace("@Setall", `<@${f.users.bot}>`));
      }
      await f.sql("UPDATE slack_connection SET allow_external_channels=false WHERE id=$1", f.installation);
      await f.send(join(f.rooms.connect));
      f.check(f.accepted.length, "paused external greeting suppressed", 4);
      for (const [target, subtype] of [[channel, "channel_join"], [f.rooms.private, "group_join"]]) {
        const ts = f.ts(), wave = { type: "message", user: f.users.alice, channel: target, subtype, ts };
        const payload = envelope(f, wave);
        if (target === f.rooms.private) f.faults.set("reactions.add", [{ error: "missing_scope" }]);
        const count = f.count("reactions.add");
        await f.send(payload);
        await f.send(payload, true);
        await f.send(envelope(f, { ...wave, user: f.users.bot, bot_id: "BTEST" }));
        f.check(f.count("reactions.add") === count + 1 && f.calls.some(c => c.op === "reactions.add" &&
          c.fields.timestamp === ts && c.fields.name === "wave") && !await f.cache("follow", target, ts), "one wave attempt, no follow " + subtype);
      }
      f.check(!f.models.length && !f.receipts.length && !(await f.chats()).length, "free joins");
    });
  },
});
