import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { linkifySlackMarkdown } from "../../agent/lib/slack-markdown";
import { preview, post, scriptedTurn } from "./flows";
import { nodes } from "./assertions";

export default defineEval<typeof config>({
  description: "Keep CJK punctuation out of links, preserve code and deliver a complete long reply.",
  tags: ["slack-protocol"],
  timeoutMs: 180_000,
  async test(t) {
    await fixture(t, "protocol", async f => {
      const url = "https://example.test/api?q=42", code = "`" + url + "`\n\n```txt\n" + url + "\n```";
      const head = "排查（" + url + "），参考 " + url + "，详情 " + url + "。\n\n" + code;
      const linked = linkifySlackMarkdown(head);
      f.check(linked.includes(code) && linked.split("[" + url + "](" + url + ")").length === 4, "URL boundaries and literal code");
      const source = head + "\n\n" + "技术附录🙂请检查配置，逐项确认。\n".repeat(1000) + "附录结束";
      const internal = await scriptedTurn(f, [source]);
      const snippet = [...f.files.values()].find(v => v.info.name === "eve-response.md");
      f.check(!!snippet && snippet.info.channels.includes(f.rooms.room) && snippet.bytes.toString() === linkifySlackMarkdown(source), "complete UTF-8 eve-response.md snippet");
      f.check(internal.posts.some(m => m.thread_ts === internal.root && m.files), "snippet in originating thread");
      const draft = await preview(f, source);
      const chunks = nodes(draft.posts).filter(n => n.type === "markdown").map(n => String(n.text));
      const clean = (s: string) => s.replace(/\s+/gu, "");
      f.check(chunks.length > 1 && chunks.every(s => s.length <= 12000 && s.isWellFormed() && !s.includes("�")) &&
        clean(chunks.join("")) === clean(linkifySlackMarkdown(source)), "complete bounded private chunks in order");
      if (draft.review) await f.click(draft.review, post);
      const shared = f.messages.filter(m => m.thread_ts === draft.root && m.user === f.users.bot);
      f.check(shared.length > 1 && shared.every(p => p.text.length <= 12000 && p.text.isWellFormed()) &&
        clean(shared.map(p => p.text).join("")) === clean(linkifySlackMarkdown(source)), "complete approved content");
    });
  },
});
