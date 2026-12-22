import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import type { ServerResponse } from "node:http";
import { telegram } from "../user-cases/telegram";
import { collect } from "./collector";

export default defineEval<typeof config>({
  description: "Private draft renewal preserves whole emoji and a throttled final reply retries once.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const progress = await import("../../agent/lib/telegram-progress");
      const { fetchFinalReply, deliverFinalReply } = await import("../../agent/lib/final-reply");
      const actor = await f.member(), tg = await telegram(f, actor), { mcp } = f.setup.userCases;
      const path = "/bot" + process.env.TELEGRAM_BOT_TOKEN + "/";
      const request = (method: string, input: unknown) => fetch(new URL(path + method, mcp.url), {
        method: "POST", body: JSON.stringify(input), headers: { "content-type": "application/json" },
      });
      const ctx: Parameters<typeof progress.handleTelegramTurnStarted>[0] = {
        state: {}, isLinked: async () => !!await tg.link(), auth: { attributes: {} },
        telegram: { chatId: tg.chatId, chatType: "private", messageThreadId: undefined,
          async startTyping() { await request("sendChatAction", { chat_id: tg.chatId, action: "typing" }); },
          async request(method, data) {
            const response = await request(method, data);
            return { ok: response.ok, status: response.status, body: await response.json() };
          } },
      };
      const drafts = () => tg.calls("sendMessageDraft").map(c => c.input as { text: string; draft_id?: number });
      const delta = (text: string) => progress.handleTelegramContentDelta({ data: { partId: "reply", kind: "text", delta: text } }, ctx);
      const now = Date.now;
      let clock = now();
      try {
        Date.now = () => clock;
        await progress.handleTelegramTurnStarted(ctx, "en");
        await progress.handleTelegramCallRequested({ data: { callId: "command", owner: { runId: "run" },
          capability: { kind: "tool", name: "bash", label: "Private input" }, input: { command: "Private input" } } }, ctx);
        f.check(!JSON.stringify(drafts()).includes("Private input") && drafts().at(-1)?.text === "Running a command…", "sanitized draft status");
        await delta("x".repeat(3999) + "😃more");
        const clipped = drafts().at(-1)!, start = drafts().length;
        f.check(clipped.text === "x".repeat(3999) + "…" && clipped.text.isWellFormed(), "whole characters at draft boundary");
        clock += 24999;
        await delta("a");
        f.check(drafts().length === start, "unchanged draft throttled");
        clock++;
        await delta("b");
        f.check(drafts().length === start + 1 && drafts().at(-1)?.draft_id === clipped.draft_id, "renew same ID after 25 seconds");
        progress.resetTelegramProgressForInteraction(ctx.state);
        await delta("Ready");
        f.check(drafts().at(-1)?.draft_id !== clipped.draft_id && drafts().at(-1)?.text === "Ready", "approval resets ID and text");
        await progress.handleTelegramContentCompleted({ data: { partId: "reply", phase: "reply", kind: "text", value: "Ready" } }, ctx);
        f.check(!ctx.state.telegramProgress, "final clears draft");
      } finally { Date.now = now; }
      const original = mcp.routes.get(path + "sendMessage");
      let attempts = 0;
      mcp.routes.set(path + "sendMessage", (req: unknown, res: ServerResponse, body: string) => {
        if (++attempts === 1) return res.writeHead(429, { "content-type": "application/json" }).end(JSON.stringify({
          ok: false, error_code: 429, parameters: { retry_after: 1 },
        }));
        return original(req, res, body);
      });
      try {
        await collect(f, async (sink, flush) => {
          const start = performance.now();
          const sent = await deliverFinalReply("telegram", () => fetchFinalReply(new URL(path + "sendMessage", mcp.url), {
            method: "POST", body: JSON.stringify({ chat_id: tg.chatId, text: "Ready" }),
          }), undefined, { ...actor, source: "agent" });
          f.check(sent.ok && attempts === 2 && performance.now() - start >= 950, "one retry after provider delay");
          f.check(tg.calls("sendMessage").map(c => c.input.text), "one confirmed delivery", ["Ready"]);
          await flush();
          f.check(sink.events.filter(e => e.event === "waka_reply_delivery_finished").map(e => e.properties.retry_count),
            "delivery retry count", [1]);
        });
      } finally { mcp.routes.set(path + "sendMessage", original); }
    });
  },
});
