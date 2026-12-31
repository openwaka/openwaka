import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { EmailMessage } from "../email";
import { sendSignInCodeEmail, signInCodeEmail, signInCodeLocale, type SignInCodeEmailInput } from "./sign-in-code-email";

const input: SignInCodeEmailInput = { email: "dan<x>@example.org", code: "042917", minutes: 10, locale: "en" };
const env = process.env as Record<string, string | undefined>;

/** Temporarily override NODE_ENV. */
async function withNodeEnv(value: string, run: () => Promise<void>) {
  const saved = env.NODE_ENV;
  env.NODE_ENV = value;
  try {
    await run();
  } finally {
    env.NODE_ENV = saved;
  }
}

describe("sign-in code email", () => {
  it("is in English only for en, puts the code first in the subject, and escapes the HTML", () => {
    const message = signInCodeEmail(input);
    assert.equal(message.to, input.email);
    assert.equal(message.subject, "042917 is your Setall sign-in code");
    assert.match(message.text, /sign-in code is 042917/);
    assert.match(message.text, /expires in 10 minutes/);
    assert.ok(message.html.includes(">042917<"));
    assert.ok(!message.html.includes("<x>"));
    assert.doesNotMatch(`${message.subject}${message.text}${message.html}`, /[\u4e00-\u9fff]/);
  });

  it("is in Chinese only for zh, with the code still first in the subject", () => {
    const message = signInCodeEmail({ ...input, locale: "zh" });
    assert.equal(message.subject, "042917 是你的 Setall 验证码");
    assert.match(message.text, /验证码是 042917，10 分钟内有效/);
    assert.ok(message.html.includes(">042917<"));
    assert.doesNotMatch(`${message.subject}${message.text}${message.html}`, /sign-in code|expires|ignore/i);
  });

  it("uses the requesting page's language, then the account's, then English", async () => {
    let lookups = 0;
    const saved = (value: unknown) => async () => {
      lookups += 1;
      return value;
    };
    assert.equal(await signInCodeLocale(new Headers({ cookie: "waka_locale=zh", "accept-language": "en" }), saved("en")), "zh");
    assert.equal(await signInCodeLocale(new Headers({ "accept-language": "zh-CN,zh;q=0.9" }), saved("en")), "zh");
    assert.equal(lookups, 0, "the account is not read when the request names a language");
    assert.equal(await signInCodeLocale(new Headers({ "accept-language": "ja" }), saved("zh")), "zh");
    assert.equal(await signInCodeLocale(undefined, saved("zh")), "zh");
    assert.equal(await signInCodeLocale(undefined, saved(null)), "en");
    assert.equal(await signInCodeLocale(undefined, saved(undefined)), "en");
  });

  it("logs the code outside production when email is not configured", async () => {
    await withNodeEnv("development", async () => {
      const lines: string[] = [];
      const result = await sendSignInCodeEmail(input, { sender: null, log: (line) => lines.push(line) });
      assert.equal(result, "logged");
      assert.deepEqual(lines, ["[dev] sign-in code for dan<x>@example.org: 042917"]);
    });
  });

  it("never logs the code or address in production", async () => {
    await withNodeEnv("production", async () => {
      const lines: string[] = [];
      const skipped = await sendSignInCodeEmail(input, { sender: null, log: (line) => lines.push(line) });
      assert.equal(skipped, "skipped");
      const sent: EmailMessage[] = [];
      assert.equal(await sendSignInCodeEmail(input, { sender: async (m) => void sent.push(m), log: (line) => lines.push(line) }), "sent");
      assert.equal(sent.length, 1);
      const failed = await sendSignInCodeEmail(input, {
        sender: async () => {
          throw new Error("email_send_failed status=500");
        },
        log: (line) => lines.push(line),
      });
      assert.equal(failed, "failed");
      assert.equal(lines.length, 3);
      assert.ok(lines.every((line) => !line.includes("example.org") && !line.includes("042917")));
    });
  });

  it("skips channel placeholders without sending or logging a code", async () => {
    for (const email of ["slack-test@SLACK.INVALID", "wa-test@whatsapp.invalid"]) {
      const result = await sendSignInCodeEmail({ ...input, email }, {
        sender: async () => assert.fail("A placeholder must not receive mail"),
        log: () => assert.fail("A placeholder must not log a code"),
      });
      assert.equal(result, "skipped");
    }
  });

  it("sends through Resend outside production too, without logging the code", async () => {
    await withNodeEnv("development", async () => {
      const sent: EmailMessage[] = [];
      const lines: string[] = [];
      const result = await sendSignInCodeEmail(input, { sender: async (m) => void sent.push(m), log: (line) => lines.push(line) });
      assert.equal(result, "sent");
      assert.equal(sent.length, 1);
      assert.ok(lines.every((line) => !line.includes("042917")));
    });
  });
});

describe("Portuguese sign-in email", () => {
  it("keeps the code prominent and translates the expiry and ignore instructions", () => {
    const message = signInCodeEmail({ ...input, locale: "pt-BR" });
    assert.equal(message.subject, "042917 é seu código de acesso à Setall");
    assert.match(message.text, /expira em 10 minutos/);
    assert.match(message.html, /ignorar este e-mail/);
    assert.doesNotMatch(message.text, /sign-in code|验证码/);
  });
});
