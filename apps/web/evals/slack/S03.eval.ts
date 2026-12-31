import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";

export default defineEval<typeof config>({
  description: "Sender enrichment follows the current audience across warm profile caches.",
  tags: ["slack-protocol"],
  timeoutMs: 180_000,
  async test(t) {
    await fixture(t, "protocol", async f => {
      const { private: internal, guest, connect } = f.rooms;
      for (const channel of [internal, guest, connect, internal]) {
        const root = f.ts(60_000);
        f.messages.push({ channel, ts: root, text: "Earlier planning question", user: f.users.alice });
        // Bob only appears in history. Sender authorization uses Alice and
        // the room roster uses users.list, so only enrichment fetches Bob.
        const reply = f.ts(30_000);
        f.messages.push({ channel, ts: reply, thread_ts: root, text: "Earlier response", user: f.users.bob });
        const { call } = await f.turn("Who asked the earlier question?", { channel, thread: root });
        const sender = call.input.split("<sender>").slice(1).map(block => block.split("</sender>")[0]);
        const link = `https://example.slack.com/archives/${channel}/p${reply.replace(".", "")}?thread_ts=${root}&cid=${channel}`;
        f.check(sender.length >= 3 && call.input.includes(link) === (channel === internal),
          "thread participants are visible, reply links only in verified internal rooms");
        f.check(sender.some(block => block.includes("Bob")) && sender.some(block => block.includes("Alice")) &&
          sender.every(block => !block.includes(f.email(block.includes("Bob") ? "bob" : "alice"))),
          "name retained and sender email omitted in every audience");
      }
      f.check(f.calls.filter(c => c.op === "users.info" && c.fields.user === f.users.bob).length, "one historical profile lookup across four audiences", 1);
    });
  },
});
