import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { randomUUID } from "node:crypto";
import { action, dispatch, envelope, signed } from "./events";
import { until } from "./observe";
import { id } from "./slack-api";

export default defineEval<typeof config>({
  description: "Signed admission, challenge verification and unmatched installation controls.",
  tags: ["slack-protocol"],
  timeoutMs: 60_000,
  async test(t) {
    await fixture(t, "protocol", async f => {
      const challenge = { type: "url_verification", challenge: randomUUID() };
      for (const options of [{ stale: true }, { bad: true }, {}]) {
        const result = await dispatch(t, f.setup.slack.tasks, signed(challenge, options));
        f.check(result.status, "verify raw timestamp and signature", options.stale || options.bad ? 401 : 200);
        if (result.status === 200) f.check(result.text, "challenge echo", challenge.challenge);
      }
      const channel = f.rooms.room;
      const { root } = await f.turn("Confirm receipt.");
      f.check(f.accepted.length === 1 && f.models[0].active.userId === f.users.alice, "normal member dispatched once");
      const base = { type: "app_mention", channel, text: "<@" + f.users.bot + "> hello", user: f.users.alice };
      for (const [team, app] of [[id("T"), f.app], [f.team, id("A")]]) {
        const before = f.calls.length;
        await f.send(envelope(f, { ...base, ts: f.ts() }, team, app));
        for (const verb of ["open", "cancel"]) {
          const interactionId = randomUUID(), userId = f.users.alice;
          const value = verb === "open" ? interactionId : JSON.stringify({ interactionId, userId, channelId: channel, threadTs: root, turnId: "turn_0" });
          const payload = action(f, f.accepted[0], userId, { type: "button", action_id: "waka_sign_in:" + verb, value });
          await f.send({ ...payload, api_app_id: app, team: { id: team } });
          const saved = await f.sql("SELECT 1 FROM chat_state_cache WHERE key_prefix='slack-sign-in-response-url' AND cache_key=$1", interactionId);
          f.check(saved.length, "N4 unmatched sign-in " + verb + " must not store callback", 0);
        }
        f.check(f.calls.length === before && f.models.length === 1, "no callbacks or model work on unmatched installation");
      }
      await f.send(envelope(f, { ...base, ts: f.ts(), user: f.users.other, bot_id: id("B") }));
      await f.message("Check", { channel: f.dm(f.users.deleted), actor: "deleted" });
      await f.message("Check", { actor: "stranger" });
      const count = f.accepted.length;
      await f.message("Do that", { actor: "guest", thread: root, follow: true });
      f.check(f.accepted.length === count && f.models.length === 1 && (await f.members()).length === 2, "invalid humans, bot and unauthorized follow");
      await f.message("App-only profile", { actor: "app", channel: f.dm(f.users.app) });
      if ((await f.members()).length > 2) await f.settled(await until("app-only request", () => f.models[1], f.signal));
      f.check(f.models.length === 1 && (await f.members()).length === 2 && (await f.chats()).length <= 1, "N5 app-only identity must not start a session");
    });
  },
});
