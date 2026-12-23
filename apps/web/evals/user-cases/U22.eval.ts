import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { protocol } from "./fixture";
import { buttons, delivery, telegram } from "./telegram";
import { until } from "../slack/observe";

export default defineEval<typeof config>({
  description: "Telegram keyboard versions and post-staging file authorization.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const { telegramBatchClick } = await import("../../agent/lib/batch-channel-controls");
      const tg = await telegram(f, await f.member()), { msg, controls, box } = await tg.keyboard("Review");
      f.check(telegramBatchClick(controls.send)?.selected, "initial subset", [1,2,3]);
      await Promise.all(controls.actions.slice(0, 2).map(data => tg.click(data, msg)));
      const edits = () => tg.calls("editMessageText").filter(c => Number(c.input.message_id) === msg && c.input.reply_markup);
      await until("edited keyboard", async () => !!edits().length, f.signal);
      const current = buttons(edits()[0]), selected = telegramBatchClick(current.send)!.selected;
      // Telegram shows the edit just before the selection behind it commits, so wait for the two to match.
      await until("selection matching the edit", async () => (await f.sql(
        "SELECT value FROM chat_state_cache WHERE key_prefix='telegram-batch-selection' AND cache_key=$1",
        JSON.stringify([tg.chatId, String(msg)])))[0].value === selected.join(","), f.signal);
      await tg.click(controls.send, msg);
      await tg.click(current.send, msg + 100);
      f.check(edits().length === 1 && selected.length === 2, "one committed toggle matches edit");
      f.check(box.attempts().length, "stale and wrong message inert", 0);
      await tg.click(current.send, msg);
      await until("selected effects", async () => box.attempts().length >= selected.length, f.signal);
      f.check(box.attempts().map(c => c.input.subject), "only current selection", selected.map(n => "Review " + n));
      for (const kind of ["file", "pdf", "linked"] as const) await delivery(f, kind);
    });
  },
});
