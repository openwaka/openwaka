import assert from "node:assert/strict";
import { test } from "node:test";

import { ensureTelegramWebhook, sendTelegramText, telegramBotUsername, telegramWebhookSecret, validTelegramWebhook } from "./telegram-bot";

const env = { NODE_ENV: "test" as const, TELEGRAM_BOT_TOKEN: "123:fake", BETTER_AUTH_SECRET: "local-test-secret" };

function webhook(header?: string) {
  return new Request("http://localhost/eve/v1/telegram", {
    headers: header ? { "x-telegram-bot-api-secret-token": header } : {},
  });
}

test("Telegram webhook verifies the derived secret and rejects missing or mismatched headers", () => {
  const secret = telegramWebhookSecret(env)!;
  assert.match(secret, /^[0-9a-f]{64}$/);
  assert.equal(telegramWebhookSecret(env), secret);
  assert.equal(validTelegramWebhook(webhook(secret), env), true);
  assert.equal(validTelegramWebhook(webhook(), env), false);
  assert.equal(validTelegramWebhook(webhook(env.TELEGRAM_BOT_TOKEN), env), false);
  assert.equal(validTelegramWebhook(webhook("0".repeat(64)), env), false);
  assert.equal(validTelegramWebhook(webhook(secret), { ...env, TELEGRAM_BOT_TOKEN: "456:fake" }), false);
  assert.equal(validTelegramWebhook(webhook(secret), { ...env, BETTER_AUTH_SECRET: "other" }), false);
  assert.equal(validTelegramWebhook(webhook(secret), { NODE_ENV: "test" }), false);
});

test("Telegram derives a webhook key from the database when Better Auth uses the default", () => {
  const fallback = { NODE_ENV: "test" as const, TELEGRAM_BOT_TOKEN: "123:fake", DATABASE_URL: "postgresql://test:long-random-password@localhost/test" };
  const secret = telegramWebhookSecret(fallback)!;
  assert.match(secret, /^[0-9a-f]{64}$/);
  assert.equal(validTelegramWebhook(webhook(secret), fallback), true);
});

test("telegramBotUsername caches per token, refreshes on rotation, and retries after failures", async (t) => {
  const savedToken = process.env.TELEGRAM_BOT_TOKEN;
  t.after(() => {
    if (savedToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = savedToken;
  });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (input: string | URL) => {
    calls += 1;
    const url = String(input);
    if (url === "https://api.telegram.org/bot999:fail-then-ok/getMe") {
      return calls === 1 ? Response.json({ ok: false }, { status: 403 }) : Response.json({ ok: true, result: { username: "recovered_bot" } });
    }
    if (url === "https://api.telegram.org/bot999:token-a/getMe") {
      return Response.json({ ok: true, result: { username: "bot_alpha" } });
    }
    if (url === "https://api.telegram.org/bot999:token-b/getMe") {
      return Response.json({ ok: true, result: { username: "bot_beta" } });
    }
    assert.fail(`Unexpected Telegram URL: ${url}`);
  });

  process.env.TELEGRAM_BOT_TOKEN = "999:fail-then-ok";
  await assert.rejects(() => telegramBotUsername(), /Telegram getMe failed/);
  assert.equal(await telegramBotUsername(), "recovered_bot");
  assert.equal(await telegramBotUsername(), "recovered_bot");
  assert.equal(calls, 2);

  process.env.TELEGRAM_BOT_TOKEN = "999:token-a";
  assert.equal(await telegramBotUsername(), "bot_alpha");
  assert.equal(await telegramBotUsername(), "bot_alpha");
  assert.equal(calls, 3);

  process.env.TELEGRAM_BOT_TOKEN = "999:token-b";
  assert.equal(await telegramBotUsername(), "bot_beta");
  assert.equal(calls, 4);
});

for (const failure of ["network", 429, 503, 403] as const) {
  test(`Telegram setup handles ${failure} without retrying direct sends`, async t => {
    const saved = { ...process.env };
    t.after(() => { process.env = saved; });
    Object.assign(process.env, env, { TELEGRAM_BOT_TOKEN: "123:" + failure, BETTER_AUTH_URL: "https://waka.example" });
    const calls: string[] = [];
    t.mock.method(globalThis, "fetch", async (input: string) => {
      const method = input.split("/").at(-1)!;
      const first = !calls.includes(method);
      calls.push(method);
      if (first) {
        if (failure === "network") throw new Error(input);
        return Response.json({ ok: false }, { status: failure, headers: { "retry-after": "0" } });
      }
      return Response.json({ ok: true, result: method === "getMe" ? { username: "TeamBot" } : true });
    });
    if (failure === 403) {
      await assert.rejects(ensureTelegramWebhook(), { message: "Telegram getMe failed" });
      assert.deepEqual(calls, ["getMe"]);
    } else {
      assert.equal(await ensureTelegramWebhook(), "TeamBot");
      assert.deepEqual(calls, ["getMe", "getMe", "setWebhook", "setWebhook"]);
    }
    await assert.rejects(sendTelegramText("1", "hello"), { message: "Telegram sendMessage failed" });
    assert.equal(calls.filter(method => method === "sendMessage").length, 1);
  });
}
