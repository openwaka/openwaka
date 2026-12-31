import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import type { Fields } from "./assertions";
import { envelope } from "./events";

export default defineEval<typeof config>({
  description: "A busy thread retains its seven-day follow independently of the fifty-message cache.",
  tags: ["slack-protocol"],
  timeoutMs: 180_000,
  async test(t) {
    await fixture(t, "protocol", async f => {
      const day = 86_400_000, channel = f.rooms.room;
      const root = f.ts(4 * day);
      await f.echo(channel, root, "Three days ago", f.ts(3 * day));
      const marker = await f.cache("follow", channel, root);
      await f.echo(channel, root, "Delayed delivery", f.ts(3.5 * day));
      f.check(!!marker && marker === await f.cache("follow", channel, root), "older echo cannot shorten follow");
      for (let i = 0; i < 65; i++) {
        await f.message("Update " + i, { actor: "dave", channel, thread: root, follow: true });
      }
      const cache = JSON.parse((await f.cache("thread", channel, root))!);
      f.check(!f.models.length && cache.messages.length === 50 && !cache.messages.some((m: Fields) => m.user === f.users.bot),
        "unlinked replies evict bot without admission");
      const result = await f.turn("Setall, summarize those updates.", { channel, thread: root, follow: true });
      f.check(result.posts.length === 1 && Number(await f.cache("follow", channel, root)) > Number(marker), "admitted and extended");

      const legacy = f.ts(day);
      await f.echo(channel, legacy, "Old cache only");
      await f.sql("DELETE FROM chat_state_cache WHERE key_prefix='openwaka:slack-follow' AND cache_key=$1", [f.installation, channel, legacy].join(":"));
      await f.turn("Setall, follow up.", { channel, thread: legacy, follow: true });
      const expired = f.ts(9 * day), index = f.models.length;
      await f.echo(channel, expired, "Old answer", f.ts(8 * day));
      await f.message("Anybody there?", { channel, thread: expired, follow: true });
      f.check(!await f.cache("follow", channel, expired) && f.models.length === index, "both historical signals expired");
      await f.turn("Restart the thread.", { channel, thread: expired });
      await f.turn("Setall, and now?", { channel, thread: expired, follow: true });

      const { hydrateSlackThreadCache } = await import("../../agent/lib/slack-thread-cache");
      const { requestSlack } = await import("../../agent/lib/slack-webhook");
      const { slackConnectionForTeam } = await import("../../lib/slack-connection");
      const connection = await slackConnectionForTeam(f.team);
      if (!connection) throw new Error("Missing seeded connection");
      const history = Array.from({ length: 51 }, (_, i) => ({ user: f.users.bob, ts: f.ts(100_000 - i * 100), text: "Note " + i }));
      const ts = history[0].ts;
      await hydrateSlackThreadCache(f.installation, channel, ts, history, true);
      const page = await requestSlack(connection, "conversations.replies", { channel, ts, limit: 50 });
      f.check(Array.isArray(page.messages) && page.messages.length === 50, "cached limit of fifty");
      f.check(page.has_more, "N3 overfull hydrated thread must retain truncation");
      await f.send(envelope(f, { type: "app_uninstalled" }));
      const remaining = await f.sql("SELECT key_prefix FROM chat_state_cache WHERE starts_with(cache_key,$1)", f.installation + ":");
      f.check(remaining.length, "disconnect clears thread, follow and active state", 0);
    });
  },
});
