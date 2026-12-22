import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everydayLive, answer, done } from "./live";
import { opened } from "../user-cases/live";
import { record } from "../slack/assertions";

export default defineEval<typeof config>({
  description: "Ask one audience question in Chinese and resume with a customer email.",
  tags: ["everyday-live"],
  timeoutMs: 360_000,
  async test(t) {
    await everydayLive(t, async f => {
      const web = await f.web(await f.member());
      const first = await f.post(web, "帮我们「极光数据」写一份新功能上线公告。3月18日上线批量导出，一次可下载多份报表，省去逐份下载的时间。" +
        "可能用于团队内部通知，也可能发客户邮件，先让我选用途。只写草稿。");
      const card = opened(first)?.request, options = card?.options ?? [];
      f.check(first.interactions.length === 1 && card?.display === "select" && card.allowFreeform === true &&
        options.length >= 2 && options.length <= 3 && options.every(o => /[\u3400-\u9fff]/.test(o.label)) &&
        options.some(o => /客户|对外/.test(o.label)) && options.some(o => /内部|团队/.test(o.label)), "one localized audience choice");
      f.check(!first.toolCalls.some(c => ["publish_doc", "write_file", "send_file"].includes(c.name)) &&
        !/尊敬的|主题[：:]|亲爱的/.test(first.reply ?? "") && !f.attempts.length, "no premature draft or delivery");
      const final = await answer(f, web, first, "外部客户邮件", /客户|对外/);
      f.check(done(final, "ask_question").some(c => /客户|对外/.test(String(record(c.output).answer))) &&
        !final.session.pendingInteractions.length && f.calls.filter(c => c.name === "ask_question").length === 1 &&
        !f.attempts.length, "resumed once with customer audience, no send");
      f.grade("极光数据 is the sender. March 18 launch of batch export. Download multiple reports at once and save time. Customer email selected.",
        { question: card?.prompt, options, email: final.reply }, {
          choice: "Is this a single neutral audience choice in Chinese without additional unrelated questions?",
          email: "Is the result a ready-to-use Chinese customer email preserving the date, feature and benefit without invented claims?",
        });
    });
  },
});
