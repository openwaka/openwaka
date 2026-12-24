import { createHash } from "node:crypto";
import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { contains, id, protocol, webSession } from "./fixture";
import { batch, mailbox, mailBatch, select } from "./mail";
import { question } from "../slack/flows";
import { offeredBudget } from "@waka/protocol/aisa-choices";
import { bounded } from "../slack/observe";

export default defineEval<typeof config>({
  description: "FIFO prompts, batch previews and quoted budget buttons require exact metadata.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const actor = await f.member(), box = await mailbox(f, actor, "Mail"), web = await f.web(actor);
      const input = mailBatch(box.account);
      const { trackOpenedInteraction, resolveTypedApprovalInput } = await import("../../agent/lib/approval-ux");
      const { channel } = await import("../../agent/channels/web");
      const first = await web.park([question()], "Question");
      await web.send("Stable");
      await bounded(first.session.nextTurn(), "question answered", f.signal);
      const { session, pending, request } = await web.park([{ toolName: batch, input }], "Select rows");
      const meta = select(session.id, request, "1,3");
      // Eve pauses on the question before executing the next tool. Replay both
      // observed open events into the real FIFO adapter at this interleaving.
      const state = {};
      for (const item of [first.pending, pending])
        trackOpenedInteraction(state, { interactionId: item.interactionId, ...item.request }, "en");
      const attributes = { batchSession: session.id, batchInteraction: pending.interactionId, batchSelection: meta.batchSelection,
        batchPreviewHash: createHash("sha256").update(meta.batchPreview).digest("hex") };
      const early = await Reflect.get(channel, "adapter").deliver({ message: "Send selected", auth: { attributes } }, { session, state });
      f.check(early === undefined && !box.attempts().length, "premature click inert");
      f.check(resolveTypedApprovalInput(state, "yes", { multiApproval: "head" }).kind, "affirmative belongs to question", "passthrough");
      for (const [name, change] of [["session", { batchInteraction: id() + "." + pending.interactionId }],
        ["preview", { batchPreview: meta.batchPreview + "!" }]] as const) {
        await web.send("Send selected", { ...meta, ...change });
        f.check(box.attempts().length, "wrong " + name + " rejected", 0);
      }
      await web.send("Send selected", meta);
      await bounded(session.nextTurn(), "selection settled", f.signal);
      await web.send("Send selected", meta);
      f.check(box.attempts().map(c => c.input.subject), "only selected rows, replay inert", ["Review 1", "Review 3"]);
      const { conversationKey, readConversation } = await import("../../agent/lib/aisa-budget");
      for (const tier of [false, true]) {
        const user = await f.member(), browser = await f.web(user);
        const data = { calls: [{ tool: "rates.lookup", arguments: { symbol: id(), bulk: true } }] };
        const start = f.models.length;
        f.script = (_, i) => i === start ? [{ toolName: "aisa_quote", input: data }] :
          i === start + 1 ? [{ toolName: "aisa_run", input: data }] : "Completed.";
        await browser.send("Check bulk rate " + f.key);
        const { sessionId } = await browser.active(), live = t.target.attach(sessionId);
        const parked = await live.nextTurn(), offer = parked.interactions.find(i => i.status === "open")!;
        const displayed = offeredBudget(offer.request.prompt);
        if (!displayed) throw new Error("Missing budget offer");
        const key = conversationKey(await webSession(user, sessionId));
        const details = { budgetInteraction: sessionId + "." + offer.interactionId, budgetMicros: String(displayed.micros) };
        const uses = () => f.setup.userCases.paid.calls.filter(c => c.name === "batch_use" && contains(c, data.calls[0].arguments.symbol));
        if (tier) {
          await browser.send(displayed.label, { ...details, budgetMicros: String(displayed.micros + 1) });
          await browser.send(displayed.label + "!", details);
          f.check(uses().length === 0 && (await readConversation(key)).cap === null, "edited budget or label inert");
        }
        await browser.send(tier ? displayed.label : "Approve", tier ? details : {});
        await bounded(live.nextTurn(), "budget settlement", f.signal);
        const saved = await readConversation(key);
        await browser.send(displayed.label, details);
        f.check(saved.cap, tier ? "exact displayed tier" : "ordinary approval grants no tier", tier ? displayed.micros : null);
        f.check(uses().length === 1 && (await readConversation(key)).until === saved.until, "single authorized spend " + tier);
      }
    });
  },
});
