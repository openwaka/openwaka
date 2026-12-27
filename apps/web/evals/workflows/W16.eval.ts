import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { telegram, buttons } from "../user-cases/telegram";
import { action, mailBatch, mailbox, select } from "../user-cases/mail";
import { bounded, until } from "../slack/observe";
import { browser } from "./browser";
import { collect } from "./collector";

export default defineEval<typeof config>({
  description: "Empty consent masks cannot send, and stale controls cannot select a fresh batch.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const { telegramBatchClick } = await import("../../agent/lib/batch-channel-controls");
      const actor = await f.member(), peer = await f.member(), web = await f.web(actor), tg = await telegram(f, peer);
      const a = await mailbox(f, actor, "Inbox"), b = await mailbox(f, peer, "Inbox");
      const open = (account: string) => [{ toolName: action, input: mailBatch(account, 4) }];
      await collect(f, async (sink, flush) => {
        await browser(web, {}, async ({ page }) => {
          type Surface = typeof window & { surface: { showBatch(body: string): void };
            choice: { interactionId: string; selection: string; preview: string } };
          let stale;
          for (const label of ["First batch", "New batch"]) {
            const { session, request } = await web.park(open(a.account), label);
            const first = label === "First batch", card = session.id + "." + request.interactionId;
            if (stale) {
              await web.send("Send selected", stale);
              f.check(!a.attempts().length && card !== stale.batchInteraction, "Web old card inert");
            }
            stale = select(session.id, request, "ALL");
            await page.evaluate(text => (window as Surface).surface.showBatch(text), "<!--waka-batch:" + card + "-->\n" + request.prompt);
            const rows = page.getByRole("checkbox");
            await page.getByRole("button", { name: "Send selected (4)" }).waitFor();
            f.check(await page.locator("input:checked").count(), label + " starts full", 4);
            for (const i of first ? [0, 1, 2, 3] : [1, 3]) await rows.nth(i).uncheck();
            if (first) f.check(await page.getByRole("button", { name: "Send selected (0)" }).isDisabled(), "Web no affirmative at zero");
            await page.getByRole("button", { name: first ? "Deny all" : "Send selected (2)" }).click();
            const choice = await page.evaluate(() => (window as Surface).choice);
            f.check(choice.interactionId === card && choice.selection === (first ? "NONE" : "1,3"), label + " submitted mask");
            await web.send(first ? "Deny all" : "Send items 1, 3", { batchInteraction: choice.interactionId,
              batchSelection: choice.selection, batchPreview: choice.preview });
            await bounded(session.nextTurn(), label + " settlement", f.signal);
            f.check(a.attempts().map(c => c.input.subject), label + " effects", first ? [] : ["Review 1", "Review 3"]);
          }
        });
        let old = "", previous = 0;
        for (const stage of ["deny", "send"]) {
          const start = f.models.length, count = tg.calls("sendMessage").length;
          f.script = (_, i) => i === start ? open(b.account) : "Done.";
          await tg.send(f.key + " " + stage);
          const card = await until("Telegram batch", () => tg.calls("sendMessage").slice(count).find(c => c.input.reply_markup), f.signal);
          let controls = buttons(card);
          f.check(telegramBatchClick(controls.send)?.selected, stage + " starts full", [1, 2, 3, 4]);
          if (old) {
            await tg.click(old, previous);
            f.check(b.attempts().length, "Telegram old card inert", 0);
          }
          old = controls.send;
          previous = card.id;
          const edits = () => tg.calls("editMessageText").filter(c => Number(c.input.message_id) === card.id && c.input.reply_markup);
          for (const i of stage === "deny" ? [1, 2, 3, 4] : [2, 4]) {
            const seen = edits().length;
            await tg.click(controls.actions.find(s => s.endsWith(":" + i))!, card.id);
            await until("keyboard update", () => edits().length > seen, f.signal);
            controls = buttons(edits().at(-1)!);
          }
          if (stage === "deny") f.check(!controls.send && !b.attempts().length, "Telegram no affirmative at zero");
          const chosen = controls.actions.find(s => s.endsWith(":" + stage))!;
          await tg.click(chosen, card.id);
          await until("Telegram " + stage, () => tg.calls("sendMessage").slice(count).some(c => c.input.text?.includes("Done.")), f.signal);
          f.check(b.attempts().map(c => c.input.subject), "Telegram " + stage + " effects", stage === "deny" ? [] : ["Review 1", "Review 3"]);
        }
        await flush();
        for (const [label, org] of [["Web", actor.orgId], ["Telegram", peer.orgId]]) {
          const events = sink.events.filter(e => e.properties.org_id === org);
          const settled = events.filter(e => e.event === "waka_approval_resolved");
          f.check(settled.map(e => e.properties.decision), label + " settlements", ["declined", "accepted"]);
          f.check(settled[0]?.properties.selected_count === 0, label + " denied selected_count");
          f.check(settled[1]?.properties.selected_count === 2, label + " accepted selected_count");
          f.check(events.filter(e => e.event === "waka_approval_action_failed" && e.properties.reason === "stale_card").length,
            label + " stale events", Number(label === "Web"));
        }
      });
    });
  },
});
