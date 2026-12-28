import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { whatsapp } from "../user-cases/whatsapp";
import { linq } from "../user-cases/linq";
import { id } from "../user-cases/fixture";
import { action, mailBatch, mailbox } from "../user-cases/mail";
import { question } from "../slack/flows";
import { until } from "../slack/observe";
import { collect } from "./collector";

export default defineEval<typeof config>({
  description: "Typed batch consent ends before the next numbered question and ordinary replies.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const { startImessageBinding } = await import("@waka/db");
      const wa = await whatsapp(f), actor = await f.member(), chat = id();
      const im = { actor, send: (text: string) => linq(f, chat, "+14155550143", text),
        replies: () => f.setup.userCases.messages.filter(m => m.chat === chat).map(m => String(m.text)) };
      await im.send((await startImessageBinding(actor.memberId)).code);
      await im.send("YES");
      await collect(f, async (sink, flush) => {
        for (const [label, wire] of [["WhatsApp", wa], ["iMessage", im]] as const) {
          const box = await mailbox(f, wire.actor, "Orders"), start = f.models.length;
          const hints = () => f.sql("SELECT 1 FROM chat_state_cache WHERE cache_key LIKE 'batch:%:' || $1", wire.actor.memberId);
          f.script = (_, n) => n === start ? [{ toolName: action, input: mailBatch(box.account) }] :
            n === start + 1 ? [question()] : n === start + 2 ? "Answered." : "Ordinary.";
          const reply = async (input: string, match: string) => {
            const count = wire.replies().length, graph = f.setup.userCases.whatsapp, seen = graph.prompts().length;
            await wire.send(input);
            await until(label + " " + match, () => wire.replies().slice(count).some(s => s.includes(match)) ||
              (wire === wa && graph.prompts().slice(seen).some(s => s.includes(match))), f.signal, 8000);
          };
          await reply("Orders " + f.key, "Review 3");
          // The channel stores the hint just after it posts the prompt.
          await until(label + " pending hint stored", async () => (await hints()).length > 0, f.signal, 8000);
          f.check((await hints()).length, label + " pending hint", 1);
          await reply("9", "");
          f.check(!box.attempts().length && f.models.length === start + 1, label + " invalid row inert");
          await reply("1,3", "Which build");
          f.check((await hints()).length, label + " batch hint cleared", 0);
          f.check(box.attempts().map(a => a.input.subject), label + " selected effects", ["Review 1", "Review 3"]);
          await reply("1", "Answered");
          f.check(f.models.at(-1)?.includes("Stable"), label + " next question answered");
          await reply("all", "Ordinary");
          f.check(f.models.length === start + 4 && box.attempts().length === 2, label + " residual hint cannot authorize");
          await flush();
          const events = sink.events.filter(e => e.event === "waka_approval_resolved" && e.properties.org_id === wire.actor.orgId);
          f.check(events.map(e => e.properties.decision), label + " single settlement", ["accepted"]);
          f.check(events[0]?.properties.selected_count === 2, label + " accepted selected_count");
          f.check(sink.events.filter(e => e.event === "waka_follow_up_received" && e.properties.org_id === wire.actor.orgId &&
            e.properties.kind === "question_answer").length, label + " question queue advanced", 1);
        }
      });
    });
  },
});
