import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { emailSenderFromEnv, type EmailMessage } from "../email";
import { invitationEmail, sendInvitationEmail, type InvitationEmailInput } from "./invitation-email";

const input: InvitationEmailInput = {
  id: "inv_123",
  email: "bob@example.org",
  role: "member",
  organizationName: "Tea <Co>",
  inviterName: "Alice",
  inviterEmail: "alice@example.org",
  locale: "en",
};

describe("email sender", () => {
  it("is off without a Resend key", async () => {
    assert.equal(await emailSenderFromEnv({}), null);
    assert.equal(await emailSenderFromEnv({ RESEND_EMAIL_DOMAIN: "openwaka.com" }), null);
  });

  it("uses the domain override without discovery and sends from noreply", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const send = await emailSenderFromEnv({ RESEND_API_KEY: "re_x", RESEND_EMAIL_DOMAIN: "openwaka.com" }, fakeFetch);
    assert.ok(send);
    await send({ to: "bob@example.org", subject: "s", text: "t", html: "<p>h</p>" });
    assert.equal(calls[0]?.url, "https://api.resend.com/emails");
    assert.equal((calls[0]?.init.headers as Record<string, string>).Authorization, "Bearer re_x");
    assert.deepEqual(JSON.parse(String(calls[0]?.init.body)), {
      from: "Setall <noreply@openwaka.com>",
      to: ["bob@example.org"],
      subject: "s",
      text: "t",
      html: "<p>h</p>",
    });
  });

  it("picks the first verified sending domain alphabetically and caches it for five minutes", async (t) => {
    let now = 0;
    t.mock.method(Date, "now", () => now);
    let lookups = 0;
    const fakeFetch: typeof fetch = async (url, init) => {
      if (String(url) === "https://api.resend.com/emails") {
        assert.equal(JSON.parse(String(init?.body)).from, "Setall <noreply@bravo.example>");
        return Response.json({});
      }
      assert.equal(String(url), "https://api.resend.com/domains");
      assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer re_discovery");
      lookups += 1;
      return Response.json({ data: [
        { name: "zulu.example", status: "verified" },
        { name: "aa.example", status: "pending" },
        { name: "ab.example", status: "verified", capabilities: { sending: "disabled" } },
        { name: "bravo.example", status: "verified" },
      ] });
    };
    const resolve = () => emailSenderFromEnv({ RESEND_API_KEY: "re_discovery" }, fakeFetch);
    const [send] = await Promise.all([resolve(), resolve()]);
    assert.ok(send);
    await send({ to: "bob@example.org", subject: "s", text: "t", html: "h" });
    now = 5 * 60_000 - 1;
    assert.ok(await resolve());
    assert.equal(lookups, 1);
    now += 1;
    assert.ok(await resolve());
    assert.equal(lookups, 2);
  });

  it("caches a pending domain for a minute before checking again", async (t) => {
    let now = 0;
    t.mock.method(Date, "now", () => now);
    let lookups = 0;
    const fakeFetch: typeof fetch = async () => {
      lookups += 1;
      return Response.json({ data: [{ name: "example.org", status: lookups === 1 ? "pending" : "verified" }] });
    };
    const resolve = () => emailSenderFromEnv({ RESEND_API_KEY: "re_pending" }, fakeFetch);
    assert.equal(await resolve(), null);
    now = 59_999;
    assert.equal(await resolve(), null);
    assert.equal(lookups, 1);
    now += 1;
    assert.ok(await resolve());
    assert.equal(lookups, 2);
  });

  it("has no sender when discovery fails", async () => {
    assert.equal(await emailSenderFromEnv({ RESEND_API_KEY: "re_http_error" }, async () => Response.json({}, { status: 403 })), null);
    assert.equal(await emailSenderFromEnv({ RESEND_API_KEY: "re_network_error" }, async () => { throw new Error(); }), null);
  });

  it("throws when Resend rejects the message", async () => {
    const fakeFetch = (async () => new Response("{}", { status: 403 })) as unknown as typeof fetch;
    const send = await emailSenderFromEnv({ RESEND_API_KEY: "re_x", RESEND_EMAIL_DOMAIN: "openwaka.com" }, fakeFetch);
    await assert.rejects(() => send!({ to: "a@b.c", subject: "s", text: "t", html: "h" }), /email_send_failed status=403/);
  });
});

describe("invitation email", () => {
  it("links to the invite page and escapes the organization name in HTML", () => {
    const message = invitationEmail(input, "https://waka.example/");
    assert.equal(message.to, "bob@example.org");
    assert.match(message.text, /https:\/\/waka\.example\/invite\/inv_123/);
    assert.match(message.text, /Tea <Co>/);
    assert.match(message.html, /Tea &lt;Co&gt;/);
    assert.doesNotMatch(message.html, /Tea <Co>/);
    assert.equal(message.subject, "Alice (alice@example.org) invited you to join Tea <Co> on Setall");
    assert.match(message.text, /as a member/);
    assert.match(invitationEmail({ ...input, role: "admin" }, "https://w.example").text, /as an admin/);
    assert.doesNotMatch(`${message.subject}${message.text}${message.html}`, /[\u4e00-\u9fff]/);
  });

  it("is in Chinese only for zh, still escaping the organization name", () => {
    const message = invitationEmail({ ...input, locale: "zh" }, "https://waka.example");
    assert.equal(message.subject, "Alice (alice@example.org) 邀请你加入 Setall 上的团队「Tea <Co>」");
    assert.match(message.text, /以成员身份加入/);
    assert.match(message.text, /用 bob@example\.org 登录 Setall/);
    assert.match(message.text, /https:\/\/waka\.example\/invite\/inv_123/);
    assert.match(message.html, /「Tea &lt;Co&gt;」/);
    assert.doesNotMatch(message.html, /Tea <Co>/);
    assert.match(invitationEmail({ ...input, locale: "zh", role: "admin" }, "https://w.example").text, /以管理员身份/);
    assert.doesNotMatch(`${message.subject}${message.text}${message.html}`, /invited|Sign in|accept/);
  });

  it("skips without a sender or base URL, and never logs the address", async () => {
    const lines: string[] = [];
    const log = (line: string) => lines.push(line);
    assert.equal(await sendInvitationEmail(input, { sender: null, baseURL: "https://w.example", log }), "skipped");
    const sent: EmailMessage[] = [];
    const sender = async (message: EmailMessage) => {
      sent.push(message);
    };
    assert.equal(await sendInvitationEmail(input, { sender, baseURL: undefined, log }), "skipped");
    assert.equal(sent.length, 0);
    assert.equal(await sendInvitationEmail(input, { sender, baseURL: "https://w.example", log }), "sent");
    assert.equal(sent.length, 1);
    assert.deepEqual(lines, [
      "invitation email skipped id=inv_123 reason=email_not_configured",
      "invitation email skipped id=inv_123 reason=no_base_url",
      "invitation email sent id=inv_123",
    ]);
  });

  it("reports a failed send without throwing, so the invitation still stands", async () => {
    const lines: string[] = [];
    const result = await sendInvitationEmail(input, {
      sender: async () => {
        throw new Error("email_send_failed status=500");
      },
      baseURL: "https://w.example",
      log: (line) => lines.push(line),
    });
    assert.equal(result, "failed");
    assert.deepEqual(lines, ["invitation email failed id=inv_123 reason=email_send_failed status=500"]);
    assert.equal(lines.join("\n").includes("bob@example.org"), false);
  });
});

describe("Portuguese invitation email", () => {
  it("translates roles while escaping names and preserving the invitation link", () => {
    const message = invitationEmail({ ...input, locale: "pt-BR", role: "admin" }, "https://waka.example");
    assert.match(message.text, /como administrador/);
    assert.match(message.text, /Entre na Setall com bob@example.org/);
    assert.match(message.html, /Tea &lt;Co&gt;/);
    assert.doesNotMatch(message.html, /Tea <Co>|invited you/);
    assert.match(message.text, /https:\/\/waka.example\/invite\/inv_123/);
  });
});
