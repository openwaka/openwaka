import { approvalItemId, db, tables } from "@waka/db";
import { eq, inArray, sql } from "drizzle-orm";
import { mockModel } from "eve/evals";
import { createAgent, createChannelHandler, type Agent } from "eve/experimental/agent";
import { sessions } from "eve/server";
import { defineTool } from "eve/tools";
import { dkimSign } from "mailauth/lib/dkim/sign";
import assert from "node:assert/strict";
import { Resolver } from "node:dns/promises";
import { createHmac, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, it, mock } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

import { emailChannelConfigured, emailEnabledForOrg, readEmailChannelSettings } from "../../lib/email-channel-config";
import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { findHeldEmail, listHeldEmails } from "./email-confirmation";
import { getAuth } from "../../lib/auth/auth";
import { mintSignInCode } from "../../lib/auth/sign-in-code";
import waitingApprovals from "../hooks/waiting-approvals";
import { changeActivityItem, getActivityHistory } from "../../lib/api/activity-api";
import { createEmailApproval, matchEmailApproval, readEmailApproval } from "./email-approval";
import { listWaitingApprovals } from "../../lib/waiting-approvals";
import { currentEmailLink, deleteDefaultEmailOrg, emailAuth, resolveEmailMember, saveDefaultEmailOrg } from "./email-auth";
import { claimInboundEmailDedup, extractTopReplyForApproval, formatInboundEmailPrompt, isAutomatedEmail, shouldSendUnknownSenderNotice, hasProviderDmarcPass } from "./email-intake";
import { loadEmailChannel } from "./web-channel-fixture";

const key = randomBytes(32);
const address = "waka@example.com";
const origin = "http://127.0.0.1:9876";
const config = {
  WAKA_EMAIL_ADDRESS: " Waka@Example.com ", WAKA_EMAIL_ORGS: "*", RESEND_API_KEY: randomUUID(), RESEND_EMAIL_DOMAIN: "example.test",
  RESEND_WEBHOOK_SECRET: "whsec_" + key.toString("base64"), WAKA_E2E_RESEND_ORIGIN: origin,
};

it("normalizes settings and gates explicit, wildcard and paid teams", async () => {
  const settings = readEmailChannelSettings(config);
  assert.equal(settings?.fromAddress, address);
  assert.equal(settings?.inboundAddress, address);
  assert.equal(settings?.webhookSecret, config.RESEND_WEBHOOK_SECRET);
  const override = randomUUID();
  assert.deepEqual(readEmailChannelSettings({ ...config, WAKA_EMAIL_WEBHOOK_SECRET: " " + override, WAKA_EMAIL_INBOUND_ADDRESS: " IN@example.com " }),
    { ...settings, webhookSecret: override, inboundAddress: "in@example.com" });
  assert.equal(emailChannelConfigured({ ...config, WAKA_EMAIL_ORGS: " " }), false);
  for (const invalid of [{ WAKA_EMAIL_ADDRESS: "" }, { WAKA_EMAIL_ADDRESS: "bad" }, { RESEND_API_KEY: "" }, { RESEND_WEBHOOK_SECRET: "" }]) {
    assert.equal(readEmailChannelSettings({ ...config, ...invalid }), null);
    assert.equal(await emailEnabledForOrg("a", { ...config, ...invalid }), false);
  }
  assert.equal(await emailEnabledForOrg("a", config), true);
  assert.equal(await emailEnabledForOrg("a", { ...config, WAKA_EMAIL_ORGS: " b, a " }), true);
  assert.equal(await emailEnabledForOrg("c", { ...config, WAKA_EMAIL_ORGS: " b, a " }), false);
  const paid = { ...config, WAKA_EMAIL_ORGS: "paid", WAKA_BILLING: "1" };
  assert.equal(await emailEnabledForOrg("a", paid, async () => false), false);
  assert.equal(await emailEnabledForOrg("a", paid, async id => id === "a"), true);
  assert.equal(await emailEnabledForOrg("a", { ...paid, WAKA_BILLING: "0" }, async () => false), true);
});

it("drops loops, automated senders and list headers", () => {
  const automated = (from: string, headers = {}) => isAutomatedEmail({ from, headers, ownAddresses: [address] });
  for (const local of ["WAKA", "no-reply", "noreply+1", "postmaster", "bounces", "notifications.help", "do-not-reply", "mailer-daemon"]) {
    assert.ok(automated(local + "@example.com"));
  }
  for (const [name, value] of Object.entries({ "Auto-Submitted": "auto-replied", Precedence: "bulk", "List-Id": "team",
    "X-Auto-Response-Suppress": "OOF", "X-Autoreply": "1", "X-Autorespond": "yes" })) {
    assert.ok(automated("person@example.com", { [name]: value }));
  }
  assert.equal(automated("Person <person@example.com>", { "Auto-Submitted": "no" }), false);
});

it("only takes DMARC pass from provider verdicts and ignores forged authentication headers", () => {
  const headers = { "ARC-Authentication-Results": "mx; dmarc=pass", "Authentication-Results": "mx; dmarc=pass" };
  assert.ok(hasProviderDmarcPass({ authentication: { dmarc: "PASS" } }));
  assert.equal(hasProviderDmarcPass({ ...{ headers } } as Parameters<typeof hasProviderDmarcPass>[0]), false);
  for (const dmarc of ["fail", "gray", "none", undefined]) {
    const authentication = { dmarc, dkim: "pass", spf: "pass" };
    assert.equal(hasProviderDmarcPass({ authentication }), false);
  }
  assert.equal(hasProviderDmarcPass({ authentication: null }), false);
  assert.equal(hasProviderDmarcPass({}), false);
});

it("isolates approval replies while leaving normal forwarded bodies intact", () => {
  assert.equal(extractTopReplyForApproval("1\n\nOn Tue Setall wrote:\n> ..."), "1");
  assert.equal(extractTopReplyForApproval("1\n\nOn Mon, Dec 28, 2026 at 10:00 AM Setall\n<waka@example.com> wrote:\n> ..."), "1");
  assert.equal(extractTopReplyForApproval("1\n\nOn Mon, Dec 28, 2026 at 10:00 AM Setall <waka@example.com>\nwrote:\n> ..."), "1");
  assert.equal(extractTopReplyForApproval("2\r\n在 周二 写道：\r\n> ..."), "2");
  assert.equal(extractTopReplyForApproval("1\n\nSetall <waka@example.com> 于2026年12月28日周一 10:00写道：\n> ..."), "1");
  assert.equal(extractTopReplyForApproval("1\n\nAm Mo., 28. Dez. 2026 um 10:00 Uhr schrieb Setall <waka@example.com>:\n> ..."), "1");
  assert.equal(extractTopReplyForApproval("1\n\nAm Mo., 28. Dez. 2026 um 10:00 Uhr schrieb Setall\n<waka@example.com>:\n> ..."), "1");
  assert.equal(extractTopReplyForApproval("1\n\nEm seg., 28 de dez. de 2026 às 10:00, Setall <waka@example.com> escreveu:\n> ..."), "1");
  assert.equal(extractTopReplyForApproval("1\n\nEm seg., 28 de dez. de 2026 às 10:00, Setall <waka@example.com>\nescreveu:\n> ..."), "1");
  assert.equal(extractTopReplyForApproval("1\n\n---- Original ----\nFrom: Setall <waka@example.com>"), "1");
  assert.equal(extractTopReplyForApproval("1\n\nSent from my iPhone\n\nOn Tue Setall wrote:\n> ..."), "1");
  assert.equal(extractTopReplyForApproval("1\n\n发自我的 iPhone"), "1");
  assert.equal(extractTopReplyForApproval("1\n\nVon meinem iPhone gesendet"), "1");
  assert.equal(extractTopReplyForApproval("1\n\nEnviado do meu iPhone"), "1");
  assert.equal(extractTopReplyForApproval("1\n\n-- \nAna\nAcme Corp"), "1");
  assert.equal(extractTopReplyForApproval("1\n\n________________________________\nFrom: Setall <waka@example.com>\nSent: Mon"), "1");
  assert.equal(extractTopReplyForApproval("1\n\n发件人: Setall <waka@example.com>"), "1");
  assert.equal(extractTopReplyForApproval("1\n\nVon: Setall <waka@example.com>"), "1");
  assert.equal(extractTopReplyForApproval("1\n\nDe: Setall <waka@example.com>"), "1");
  assert.equal(extractTopReplyForApproval("1,3\n> ..."), "1,3");
  assert.equal(extractTopReplyForApproval("1, but change the recipient\n\nOn Tue Setall wrote:\n> ..."), "1, but change the recipient");
  const body = "Please review\n--- Original Message ---\nFrom: Ana\nKeep all of this";
  assert.ok(formatInboundEmailPrompt({ subject: "Fwd", from: "a@example.com", to: [address], ownAddresses: [address], body }).endsWith(body));
});

const orgId = randomUUID(), secondOrg = randomUUID();
const person = () => ({ userId: randomUUID(), memberId: randomUUID(), email: randomUUID() + "@example.com" });
const ana = person(), ben = person(), reviewer = person(), reader = person();
const saved = { ...process.env };
const originals = new Map<string, string>();
const inbox = new Map<string, ReturnType<typeof incoming>>();
type Outbound = { to: string[]; from: string; reply_to: string; subject: string; text: string; html: string;
  cc?: string[]; bcc?: string[]; headers: Record<string, string>; attachments?: { filename: string; content: string }[] };
const sent: Outbound[] = [];
const deliveredIds = new Map<Outbound, string>();
const sentEmails = new Map<string, string>();
const notices: Outbound[] = [];
let hideSentId = false;
let unavailablePath: string | undefined;
const turns: string[] = [], executed: string[] = [];
const selections: unknown[] = [];
const downloads: string[] = [];
let runtime: Agent;
let fileBytes: () => string[];
let handler: ReturnType<typeof createChannelHandler>;
let active: Awaited<ReturnType<typeof loadEmailChannel>>;

function incoming(from: string, text: string, headers: Record<string, string> = {}) {
  return { id: randomUUID(), from, text, headers, subject: "The same subject", message_id: `<${randomUUID()}@example.com>`,
    to: [address], cc: [] as string[], authentication: { dmarc: "pass" }, created_at: new Date().toISOString(),
    attachments: [] as { id?: string; filename: string; content_type: string; download_url: string; size?: number }[] };
}

async function resend(input: RequestInfo | URL, init?: RequestInit) {
  const req = new Request(input, init);
  const url = new URL(req.url);
  if (url.origin === "https://raw.example.test") {
    assert.equal(req.headers.has("authorization"), false);
    assert.equal(req.redirect, "error");
    const raw = originals.get(url.pathname);
    return raw ? new Response(raw) : new Response(null, { status: 503 });
  }
  if (url.href === "https://api.resend.com/emails") {
    assert.equal(req.method, "POST");
    notices.push(await req.json());
    return unavailablePath === url.pathname ? new Response(null, { status: 503 }) : Response.json({ id: randomUUID() });
  }
  assert.equal(url.origin, origin);
  if (url.pathname === unavailablePath) return new Response(null, { status: 503 });
  if (url.pathname.startsWith("/files/")) {
    assert.equal(req.headers.has("authorization"), false);
    downloads.push(url.pathname);
    return new Response("bytes of " + url.pathname.slice(7));
  }
  assert.equal(req.headers.get("authorization"), "Bearer " + config.RESEND_API_KEY);
  if (req.method === "POST" && url.pathname === "/emails") {
    const outgoing = await req.json(), id = randomUUID();
    const mid = `<${id}@email.amazonses.com>`;
    sent.push(outgoing);
    deliveredIds.set(outgoing, mid);
    sentEmails.set(id, mid);
    return Response.json({ id });
  }
  if (req.method === "GET" && /^\/emails\/[^/]+$/.test(url.pathname)) {
    const id = url.pathname.split("/")[2]!;
    return Response.json({ id, message_id: hideSentId ? null : sentEmails.get(id) });
  }
  const row = inbox.get(url.pathname.split("/")[3]!);
  assert.ok(row);
  return Response.json(url.pathname.endsWith("/attachments") ? { data: row.attachments } : row);
}

async function signIn(email: string) {
  const otp = await mintSignInCode(email);
  const response = await (await getAuth()).api.signInEmailOTP({ body: { email, otp }, asResponse: true });
  assert.equal(response.status, 200);
  return response.headers.getSetCookie().map(cookie => cookie.split(";")[0]).join("; ");
}

const pending: Promise<unknown>[] = [];
async function deliver(mail: ReturnType<typeof incoming>, valid = true) {
  inbox.set(mail.id, mail);
  const body = JSON.stringify({ type: "email.received", created_at: mail.created_at, data: { ...mail, email_id: mail.id } });
  const id = randomUUID(), timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", valid ? key : randomBytes(32)).update(`${id}.${timestamp}.${body}`).digest("base64");
  const response = await handler(new Request("https://example.com/eve/v1/email", { method: "POST", body, headers: {
    "content-type": "application/json", "svix-id": id, "svix-timestamp": timestamp, "svix-signature": "v1," + signature,
  } }));
  assert.equal(response.status, valid ? 200 : 401);
  while (pending.length) await Promise.all(pending.splice(0));
}

async function waitFor(count: number) {
  for (let i = 0; i < 200 && sent.length < count; i++) await delay(15);
  assert.equal(sent.length, count, JSON.stringify(sent.map(row => row.text)));
}

describe("signed email webhooks through embedded Eve", { concurrency: 1 }, () => {
  before(async () => {
    process.env = { ...saved, ...config, BETTER_AUTH_URL: "https://example.com", BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
      WAKA_BILLING: "0", WAKA_EMAIL_INBOUND_ADDRESS: "", WAKA_EMAIL_WEBHOOK_SECRET: "" };
    await db.insert(tables.organization).values([orgId, secondOrg].map(id => ({ id, name: "Test " + id, slug: id })));
    for (const { userId, memberId, email } of [ana, ben, reviewer, reader]) {
      await db.insert(tables.user).values({ id: userId, name: "Member", email, emailVerified: true });
      await db.insert(tables.member).values({ id: memberId, userId, organizationId: orgId, role: "member" });
    }
    mock.method(globalThis, "fetch", resend);
    active = await loadEmailChannel();
    const adapter = Reflect.get(active.channel, "adapter") as {
      deliver(payload: { message?: string | { type: string; data: string }[] }): unknown;
    };
    const spy = mock.method(adapter, "deliver");
    fileBytes = () => spy.mock.calls.flatMap(({ arguments: [payload] }) =>
      Array.isArray(payload.message) ? payload.message.filter(part => part.type === "file").map(part => Buffer.from(part.data.split(",")[1]!, "base64").toString()) : []);
    runtime = createAgent({
      hooks: [waitingApprovals],
      model: mockModel(({ lastUserMessage, userMessageCount, toolResults }) => {
        assert.ok(lastUserMessage);
        turns.push(lastUserMessage);
        if (lastUserMessage.includes("run tool") && !toolResults.length) {
          return { toolCalls: [{ name: "record", input: {
            confirm: lastUserMessage.includes("confirm"),
            batch: lastUserMessage.includes("batch"),
            budget: lastUserMessage.includes("budget"),
          } }] };
        }
        return "Turn " + userMessageCount + " **done** " + lastUserMessage;
      }),
      tools: { record: defineTool({
        description: "Record the current session", inputSchema: z.object({ confirm: z.boolean(), batch: z.boolean(), budget: z.boolean().optional() }),
        approval: {
          request: ({ toolInput }) => toolInput?.confirm ? "user-approval" : "approved",
          prompt: ({ input }) => input.batch
            ? "Proceed with these 3 actions?\n• First\n• Second\n• Third"
            : input.budget
              ? "Run this paid lookup?\nOptional conversation budget (7 days) · US$5"
              : "Record this change?",
          response: ({ request, response }) => {
            if (request.toolInput?.batch && response.decision === "approve") {
              const attrs = response.principal.attributes;
              if (attrs.batchInteraction !== request.interactionId) return { status: "rejected", reason: "Missing selection" };
              selections.push(attrs.batchSelection);
            }
            if (request.toolInput?.budget && response.decision === "approve") {
              selections.push(response.principal.attributes.budgetMicros ?? null);
            }
            return { status: "allowed" };
          },
        },
        execute: async (_, ctx) => { executed.push(ctx.session.id); return { ok: true }; },
      }) },
    }, { channels: { email: active.channel } });
    handler = createChannelHandler(runtime, "email", { strictPath: true, waitUntil: task => pending.push(task) });
    mock.method(sessions, "respond", (id: string, answers: Parameters<typeof sessions.respond>[1], options: Parameters<typeof sessions.respond>[2]) =>
      runtime.session(id).respond(answers, { auth: options?.auth }));
  });

  after(async () => {
    await runtime?.close();
    mock.restoreAll();
    process.env = saved;
    await db.delete(tables.organization).where(inArray(tables.organization.id, [orgId, secondOrg]));
    await db.delete(tables.user).where(inArray(tables.user.id, [ana.userId, ben.userId, reviewer.userId, reader.userId]));
    await db.$client.end();
  });

  it("claims provider IDs, normalized Message-IDs and notice windows atomically", async () => {
    const id = randomUUID(), mid = randomUUID();
    assert.deepEqual((await Promise.all([claimInboundEmailDedup(id, mid), claimInboundEmailDedup(id, mid)])).sort(), [false, true]);
    assert.equal(await claimInboundEmailDedup(id, randomUUID()), false);
    assert.equal(await claimInboundEmailDedup(randomUUID(), " <" + mid.toUpperCase() + "> "), false);
    assert.ok(await shouldSendUnknownSenderNotice(ana.email));
    assert.equal(await shouldSendUnknownSenderNotice(ana.email.toUpperCase()), false);
    await db.execute(sql`UPDATE chat_state_cache SET expires_at = now() WHERE key_prefix = 'openwaka:email-unknown' AND cache_key = encode(sha256(convert_to(${ana.email}, 'UTF8')), 'hex')`);
    assert.ok(await shouldSendUnknownSenderNotice(ana.email));
  });

  it("checks verification, chooses preference then latest session then earliest membership, and rechecks live identity", async () => {
    const userId = ana.userId;
    await db.insert(tables.member).values({ id: randomUUID(), organizationId: secondOrg, userId, role: "member", createdAt: new Date(Date.now() + 1000) });
    const collision = randomUUID();
    await db.insert(tables.user).values({ id: collision, name: "Other member", email: ana.email.toUpperCase(), emailVerified: true });
    assert.equal(await resolveEmailMember(ana.email), null);
    await db.delete(tables.user).where(eq(tables.user.id, collision));
    const first = await resolveEmailMember(ana.email.toUpperCase());
    assert.equal(first?.memberId, ana.memberId);
    const auth = emailAuth(first!, { emailThreadId: "example" });
    await db.insert(tables.session).values({ id: randomUUID(), userId, token: randomUUID(), activeOrganizationId: secondOrg, expiresAt: new Date(Date.now() + 60000) });
    assert.equal((await resolveEmailMember(ana.email))?.orgId, secondOrg);
    await saveDefaultEmailOrg(userId, orgId);
    assert.equal((await resolveEmailMember(ana.email))?.orgId, orgId);
    assert.equal((await resolveEmailMember(ana.email, { ...config, WAKA_EMAIL_ORGS: secondOrg }))?.orgId, secondOrg);
    assert.ok(await currentEmailLink(auth));
    await db.update(tables.user).set({ emailVerified: false }).where(eq(tables.user.id, userId));
    assert.equal(await resolveEmailMember(ana.email), null);
    assert.equal(await currentEmailLink(auth), false);
    await db.update(tables.user).set({ emailVerified: true }).where(eq(tables.user.id, userId));
    await db.delete(tables.session).where(eq(tables.session.userId, userId));
    await deleteDefaultEmailOrg(userId);
  });

  it("ignores bad signatures, unverified strangers, auto replies and misdirected mail without invoking Eve", async () => {
    await deliver(incoming(ana.email, "forged"), false);
    const failed = incoming(person().email, "spoofed");
    failed.authentication.dmarc = "fail";
    await deliver(failed);
    assert.equal(notices.length, 0);
    await deliver(incoming(ana.email, "away", { "Auto-Submitted": "auto-replied" }));
    await deliver({ ...incoming(ana.email, "unrelated"), to: [ben.email] });
    assert.deepEqual([sent.length, turns.length], [0, 0]);
    const stranger = person().email;
    await deliver(incoming(stranger, "hello"));
    await deliver(incoming(stranger, "hello again"));
    assert.deepEqual([sent.length, turns.length], [1, 0]);
    assert.match(sent[0]!.text, /verified email/);
    assert.doesNotMatch(sent[0]!.text, new RegExp(orgId));
  });

  it("isolates concurrent senders and ignores another sender's References", async () => {
    const start = sent.length;
    const a = incoming(ana.email, "only Ana"), b = incoming(ben.email, "only Ben");
    await Promise.all([deliver(a), deliver(b)]);
    await waitFor(start + 2);
    for (const mail of [a, b]) {
      const reply = sent.slice(start).find(row => row.to[0] === mail.from)!;
      assert.deepEqual(reply.to, [mail.from]);
      assert.match(reply.text, new RegExp("Turn 1.*" + mail.text, "s"));
      assert.equal(reply.headers["In-Reply-To"], mail.message_id);
    }
    await deliver(incoming(ben.email, "another thread", { References: a.message_id }));
    await waitFor(start + 3);
    assert.deepEqual(sent.at(-1)?.to, [ben.email]);
    assert.match(sent.at(-1)!.text, /Turn 1/);
  });

  it("executes once on duplicate delivery, replies only to the sender and continues the session by Message-ID", async () => {
    const start = sent.length, prior = executed.length;
    const mail = incoming(ana.email, "run tool");
    mail.cc = ["external@example.com"];
    await Promise.all([deliver(mail), deliver(mail)]);
    await waitFor(start + 1);
    const reply = sent[start]!;
    assert.equal(executed.length, prior + 1);
    assert.match(turns.at(-1)!, /Cc: external@example.com/);
    assert.deepEqual(reply.to, [ana.email]);
    assert.equal(reply.cc, undefined);
    assert.equal(reply.bcc, undefined);
    assert.equal(reply.from, "Setall <" + address + ">");
    assert.equal(reply.reply_to, address);
    assert.match(reply.html, /<strong>done<\/strong>/);
    assert.equal(reply.headers["In-Reply-To"], mail.message_id);
    assert.equal(reply.headers.References, mail.message_id);
    const mid = deliveredIds.get(reply)!;
    assert.equal(reply.subject, "Re: " + mail.subject);
    await deliver(incoming(ana.email, "continue", { "In-Reply-To": mid }));
    await waitFor(start + 2);
    assert.match(sent.at(-1)!.text, /Turn 2/);
    assert.ok(sent.at(-1)!.headers.References?.includes(mid));
    const messages = [];
    for await (const event of runtime.session(executed.at(-1)!).stream({ follow: false })) {
      if (event.type === "delivery.consumed") messages.push(event);
    }
    assert.equal(messages.length, 2);
  });

  it("passes both contracts as bytes to Eve and preserves the forward, skipping unsafe and oversized files", async () => {
    const start = sent.length;
    const mail = incoming(ben.email, "run tool\n--- Original Message ---\nFrom: Ana\nReview both contracts");
    mail.attachments = ["v1.txt", "v2.txt"].map(filename => ({ filename, content_type: "text/plain", download_url: origin + "/files/" + filename }));
    mail.attachments.push({ ...mail.attachments[0]!, download_url: "http://bad.example/file" }, { ...mail.attachments[0]!, size: 26 * 1024 * 1024 });
    await deliver(mail);
    await waitFor(start + 1);
    assert.deepEqual(downloads, ["/files/v1.txt", "/files/v2.txt"]);
    assert.ok(turns.at(-1)?.includes("Review both contracts"));
    assert.match(turns.at(-1)!, /2 attachment/);
    const files = [];
    for await (const event of runtime.session(executed.at(-1)!).stream({ follow: false })) {
      if (event.type === "delivery.consumed") files.push(...event.data.parts.filter(part => part.kind === "file"));
    }
    assert.equal(files.length, 2);
    assert.deepEqual(files.map(file => file.filename), ["v1.txt", "v2.txt"]);
    assert.deepEqual(fileBytes(), ["bytes of v1.txt", "bytes of v2.txt"]);
  });

  it("restores the original subject and parent in a fresh worker for attachments", async () => {
    const mail = incoming(ana.email, "run tool confirm");
    const start = sent.length;
    await deliver(mail);
    await waitFor(start + 1);
    const token = /\/approvals\/([\w-]+)/.exec(sent[start]!.text)![1]!;
    const record = await readEmailApproval(token);
    const thread = record!.emailThreadId!;
    // A restored thread can post in an Eve worker that never handled a webhook.
    const { WakaEmailAdapter } = await import("./email-adapter");
    const { createPostgresState } = await import("@chat-adapter/state-pg");
    const state = createPostgresState({ client: db.$client, autoCreateSchema: false, keyPrefix: "openwaka:email" });
    const cold = new WakaEmailAdapter(readEmailChannelSettings(config)!, state, resend);
    await cold.postMessage(thread, { markdown: "report", files: [{ filename: "report.txt", data: Buffer.from("data") }] });
    const file = sent.at(-1)!;
    assert.equal(file.subject, "Re: " + mail.subject);
    assert.equal(file.headers["In-Reply-To"], mail.message_id);
    assert.ok(file.headers.References?.includes(mail.message_id));
  });

  it("keeps a submitted video in the sender's email thread", async () => {
    const member = await resolveEmailMember(ana.email);
    assert.ok(member);
    const thread = "resend:" + ana.email + ":0123456789abcdef";
    const auth = emailAuth(member, { emailThreadId: thread });
    const { postVideoNotice } = await import("./video-notice");
    const url = "https://example.com/wave.mp4";
    await postVideoNotice(auth, { platform: "email", channelId: thread, chatType: "p2p" }, url, randomUUID());
    assert.deepEqual(sent.at(-1)?.to, [ana.email]);
    assert.ok(sent.at(-1)?.text.includes(url));
  });

  it("sends a file only to the thread bound to the verified sender", async () => {
    const member = await resolveEmailMember(ana.email);
    assert.ok(member);
    const thread = "resend:" + ana.email + ":0123456789abcdef";
    const auth = emailAuth(member, { emailThreadId: thread });
    const file = { filename: "contract.pdf", data: Buffer.from("contract"), mimeType: "application/pdf" };
    const signal = new AbortController().signal;
    await assert.rejects(active.deliverEmailFile(thread.replace(ana.email, ben.email), file, auth, signal));
    const wrong = thread.replace(ana.email, ben.email);
    await assert.rejects(active.deliverEmailFile(wrong, file, emailAuth(member, { emailThreadId: wrong }), signal));
    await active.deliverEmailFile(thread, file, auth, signal);
    const reply = sent.at(-1)!;
    assert.deepEqual(reply.to, [ana.email]);
    assert.equal(reply.attachments?.[0]?.content, file.data.toString("base64"));
  });

  it("limits the default team API to enabled memberships", async () => {
    const routes = await import("../../app/api/orgs/[orgId]/channels/email/route");
    const cookie = await signIn(ana.email);
    const params = { params: Promise.resolve({ orgId }) };
    const url = "https://example.com/api/orgs/" + orgId + "/channels/email";
    const put = (defaultOrgId: string) => routes.PUT(new Request(url, { method: "PUT", headers: { cookie }, body: JSON.stringify({ defaultOrgId }) }), params);
    assert.equal((await routes.GET(new Request(url), params)).status, 401);
    const data = await (await routes.GET(new Request(url, { headers: { cookie } }), params)).json();
    assert.equal(data.senderEmail, ana.email);
    assert.equal(data.enabled, true);
    assert.equal(data.eligibleOrgs.length, 2);
    assert.equal((await put(randomUUID())).status, 404);
    process.env.WAKA_EMAIL_ORGS = orgId;
    assert.equal((await put(secondOrg)).status, 404);
    process.env.WAKA_EMAIL_ORGS = "*";
    assert.equal((await (await put(secondOrg)).json()).defaultOrgId, secondOrg);
    assert.equal((await (await put(orgId)).json()).defaultOrgId, orgId);
  });

  const post = (token: string, cookie: string, optionId: string) => handler(new Request("https://example.com/eve/v1/email/approvals", {
    method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ token, optionId }),
  }));

  it("hides expired links and rejects a replacement membership or changed address", async () => {
    const routes = await import("../../app/api/approvals/[token]/route");
    const cookie = await signIn(ben.email);
    const input = { orgId, userId: ben.userId, memberId: ben.memberId, sessionId: randomUUID(), interactionId: randomUUID(),
      prompt: "Record this change?", options: [{ id: "approve", label: "Approve" }], locale: "en" as const };
    const { token } = await createEmailApproval(input);
    const stale = await createEmailApproval({ ...input, memberId: randomUUID() });
    const changed = await createEmailApproval({ ...input, emailSender: ana.email });
    const request = new Request("https://example.com/api/approvals/" + token, { headers: { cookie } });
    const params = (token: string) => ({ params: Promise.resolve({ token }) });
    assert.equal((await routes.GET(request, params(stale.token))).status, 404);
    assert.equal((await routes.GET(request, params(changed.token))).status, 404);
    assert.equal((await post(changed.token, cookie, "approve")).status, 404);
    assert.equal((await post(stale.token, cookie, "approve")).status, 404);
    assert.equal((await post(token, "", "approve")).status, 404);
    assert.equal((await routes.GET(request, params(token))).status, 200);
    await db.execute(sql`UPDATE chat_state_cache SET expires_at = now() WHERE key_prefix = 'openwaka:email-approval' AND cache_key = ${token}`);
    assert.equal((await routes.GET(request, params(token))).status, 404);
    assert.equal((await post(token, cookie, "approve")).status, 404);
  });

  for (const choice of ["web", "reply", "deny", "concurrent clicks", "batch reply", "batch web", "deny reply"]) {
    it("pauses for the requester and settles once by " + choice, async () => {
      const start = sent.length, prior = executed.length;
      const routes = await import("../../app/api/approvals/[token]/route");
      const batch = choice.startsWith("batch");
      const mail = incoming(ana.email, batch ? "run tool confirm batch" : "run tool confirm");
      await deliver(mail);
      await waitFor(start + 1);
      const card = sent[start]!;
      assert.equal(card.subject, "Re: " + mail.subject);
      assert.equal(card.headers["In-Reply-To"], mail.message_id);
      assert.equal(card.headers.References, mail.message_id);
      assert.match(card.text, batch ? /1\. First/ : /1\. Approve/);
      assert.match(card.text, batch ? /ALL \/ NONE/ : /2\. Deny/);
      const token = /\/approvals\/([\w-]+)/.exec(card.text)?.[1];
      assert.ok(token);
      assert.ok(card.html.includes('href="https://example.com/approvals/' + token + '"'));
      const record = await readEmailApproval(token);
      assert.ok(record);
      assert.equal(Boolean(await matchEmailApproval(ana.memberId, record.emailThreadId!, "3", new Date())), batch);
      assert.equal(Boolean(await matchEmailApproval(ana.memberId, record.emailThreadId!, "99", new Date())), false);
      if (batch) assert.equal(record.options.find(option => option.id === "approve")?.label, "Approve all");
      const waiting = (await listWaitingApprovals(orgId, ana.userId)).find(row => row.interactionId === record.interactionId);
      assert.equal(waiting?.channel, "email");
      assert.equal(waiting?.url, "/approvals/" + token);
      const actor = { organizationId: orgId, userId: ana.userId };
      const id = approvalItemId(record.sessionId, record.interactionId);
      assert.ok(await changeActivityItem(actor, id, "seen"));
      assert.equal(executed.length, prior);
      const params = { params: Promise.resolve({ token }) };
      const url = "https://example.com/api/approvals/" + token;
      const get = (cookie: string) => routes.GET(new Request(url, { headers: { cookie } }), params);
      const user = await signIn(ana.email), other = await signIn(ben.email);
      assert.equal((await get(other)).status, 404);
      assert.equal((await post(token, other, "approve")).status, 404);
      const waitingBody = await (await get(user)).json();
      assert.deepEqual([waitingBody.status, waitingBody.outcome, waitingBody.batchSize], ["pending", null, batch ? 3 : null]);
      assert.equal((await post(token, user, "other")).status, 400);
      process.env.WAKA_EMAIL_ORGS = secondOrg;
      assert.equal((await post(token, user, "approve")).status, 404);
      process.env.WAKA_EMAIL_ORGS = "*";
      if (choice.endsWith("reply")) {
        const text = choice === "deny reply" ? "deny\n\n在 周二 写道：" : (batch ? "1,3" : "approve") + "\n\nOn Tue Setall wrote:";
        await deliver(incoming(ana.email, text + "\n> " + card.text, { "In-Reply-To": deliveredIds.get(card)! }));
      } else if (choice === "concurrent clicks") {
        const results = await Promise.all([post(token, user, "approve"), post(token, user, "approve")]);
        assert.deepEqual(results.map(response => response.status).sort(), [200, 409]);
      } else {
        const response = await post(token, user, choice === "deny" ? "deny" : "approve");
        assert.deepEqual(await response.json(), { ok: true, outcome: choice === "deny" ? "denied" : "approved" });
      }
      await waitFor(start + 2);
      assert.deepEqual(sent.at(-1)?.to, [ana.email]);
      assert.match(sent.at(-1)!.text, /done/);
      const settledBody = await (await get(user)).json();
      assert.deepEqual([settledBody.status, settledBody.outcome], ["settled", choice.startsWith("deny") ? "denied" : "approved"]);
      assert.equal((await post(token, user, "approve")).status, 409);
      assert.equal(executed.length, prior + (choice.startsWith("deny") ? 0 : 1));
      if (batch) assert.equal(selections.at(-1), choice === "batch web" ? "ALL" : "1,3");
      assert.equal((await listWaitingApprovals(orgId, ana.userId)).some(row => row.interactionId === record.interactionId), false);
      const history = await getActivityHistory(actor, { source: "email" });
      assert.equal(history.items.find(item => item.id === id)?.source, "email");
    });
  }

  it("approves replies from localized Gmail, iPhone, Outlook and inline-logo signatures without approving modified text", async () => {
    const cases: { name: string; body: string; logo?: boolean }[] = [
      { name: "en-wrapped-wrote", body: "1\n\nOn Mon, Dec 28, 2026 at 10:00 AM Setall <waka@example.com>\nwrote:\n> " },
      { name: "zh-gmail", body: "1\n\nSetall <waka@example.com> 于2026年12月28日周一 10:00写道：\n> " },
      { name: "de-gmail", body: "1\n\nAm Mo., 28. Dez. 2026 um 10:00 Uhr schrieb Setall <waka@example.com>:\n> " },
      { name: "pt-gmail", body: "1\n\nEm seg., 28 de dez. de 2026 às 10:00, Setall <waka@example.com> escreveu:\n> " },
      { name: "pt-wrapped-escreveu", body: "1\n\nEm seg., 28 de dez. de 2026 às 10:00, Setall <waka@example.com>\nescreveu:\n> " },
      { name: "qq-original", body: "1\n\n---- Original ----\nFrom: Setall <waka@example.com>\n" },
      { name: "iphone", body: "1\n\nSent from my iPhone\n\nOn Tue Setall wrote:\n> " },
      { name: "outlook", body: "1\n\n________________________________\nFrom: Setall <waka@example.com>\n" },
      { name: "inline-logo", body: "1\n\n-- \nAna\n", logo: true },
    ];
    for (const item of cases) {
      const start = sent.length, prior = executed.length;
      await deliver(incoming(ana.email, "run tool confirm"));
      await waitFor(start + 1);
      const card = sent[start]!;
      const token = /\/approvals\/([\w-]+)/.exec(card.text)?.[1];
      assert.ok(token, item.name);
      const reply = incoming(ana.email, item.body + card.text, { "In-Reply-To": deliveredIds.get(card)! });
      if (item.logo) {
        reply.attachments = [{ filename: "logo.png", content_type: "image/png", download_url: origin + "/files/logo.png" }];
      }
      await deliver(reply);
      await waitFor(start + 2);
      assert.equal(executed.length, prior + 1, item.name);
      assert.equal((await readEmailApproval(token))?.outcome, "approved", item.name);
    }

    // Extra text after "1" stays an ordinary steering message and does not execute the tool.
    const start = sent.length, prior = executed.length;
    await deliver(incoming(ana.email, "run tool confirm"));
    await waitFor(start + 1);
    const card = sent[start]!;
    await deliver(incoming(ana.email, "1, but change the recipient\n\nOn Tue Setall wrote:\n> " + card.text, {
      "In-Reply-To": deliveredIds.get(card)!,
    }));
    await waitFor(start + 2);
    assert.equal(executed.length, prior);
    assert.match(sent.at(-1)!.text, /change the recipient/);
  });

  it("keeps email budget offers alive for 24 hours and accepts reply 2", async () => {
    const start = sent.length, prior = executed.length;
    await deliver(incoming(ana.email, "run tool confirm budget"));
    await waitFor(start + 1);
    const card = sent[start]!;
    assert.match(card.text, /2\. Approve up to US\$5/);
    const token = /\/approvals\/([\w-]+)/.exec(card.text)?.[1];
    assert.ok(token);
    const record = await readEmailApproval(token);
    assert.ok(record);
    const cacheKey = `batch:${record.emailThreadId}:${ana.memberId}`;
    const { rows: [row] } = await db.execute<{ long_ttl: boolean }>(sql`
      SELECT expires_at > now() + interval '20 hours' AS long_ttl
      FROM chat_state_cache WHERE key_prefix = 'openwaka:email' AND cache_key = ${cacheKey}
    `);
    assert.equal(row?.long_ttl, true);
    await deliver(incoming(ana.email, "2\n\nSent from my iPhone", { "In-Reply-To": deliveredIds.get(card)! }));
    await waitFor(start + 2);
    assert.equal(executed.length, prior + 1);
    assert.equal(selections.at(-1), "5000000");
  });

  it("tells verified members of disabled teams that email is not turned on for their team", async () => {
    const disabledOrg = randomUUID(), member = person();
    await db.insert(tables.organization).values({ id: disabledOrg, name: "Disabled Team", slug: disabledOrg });
    await db.insert(tables.user).values({ id: member.userId, name: "Member", email: member.email, emailVerified: true });
    await db.insert(tables.member).values({ id: member.memberId, userId: member.userId, organizationId: disabledOrg, role: "member" });
    const start = sent.length;
    process.env.WAKA_EMAIL_ORGS = orgId;
    try {
      await deliver(incoming(member.email, "hello"));
      assert.equal(sent.length, start + 1);
      assert.match(sent.at(-1)!.text, /not turned on for your team/);
      assert.doesNotMatch(sent.at(-1)!.text, /Disabled Team/);
    } finally {
      process.env.WAKA_EMAIL_ORGS = "*";
      await db.delete(tables.organization).where(eq(tables.organization.id, disabledOrg));
      await db.delete(tables.user).where(eq(tables.user.id, member.userId));
    }
  });
  it("admits an aligned DKIM signature from the raw download without a DMARC pass", async t => {
    const start = sent.length;
    const mail = incoming(ben.email, "signed request");
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const key = publicKey.export({ type: "spki", format: "der" }).toString("base64");
    t.mock.method(Resolver.prototype, "resolveTxt", async (name: string) => {
      assert.equal(name, "test._domainkey.example.com");
      return [["v=DKIM1; k=rsa; p=" + key]];
    });
    const body = [`From: ${mail.from}`, `To: ${address}`, `Subject: ${mail.subject}`, `Message-ID: ${mail.message_id}`, "", mail.text, ""].join("\r\n");
    const { signatures } = await dkimSign(body, { signatureData: [{
      signingDomain: "example.com", selector: "test", privateKey: privateKey.export({ type: "pkcs8", format: "pem" }),
    }] });
    originals.set("/" + mail.id, signatures + body);
    Object.assign(mail, { authentication: { dmarc: "gray" }, raw: { download_url: "https://raw.example.test/" + mail.id } });
    await deliver(mail);
    await waitFor(start + 1);
    assert.match(turns.at(-1)!, /signed request/);
    assert.deepEqual(await listHeldEmails(ben.userId, orgId, ben.email), []);
  });

  const decide = (cookie: string, token: string, action = "confirm", team = orgId) => handler(new Request("https://example.com/eve/v1/email/confirm", {
    method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ token, action, orgId: team }),
  }));

  for (const via of ["web", "reply"]) {
    for (const option of ["approve", "deny"]) {
      it(`handles a confirmed request once by ${via} ${option}`, async () => {
        const cookie = await signIn(ana.email);
        const start = sent.length, prior = executed.length;
        const confirm = async (mail: ReturnType<typeof incoming>) => {
          mail.authentication.dmarc = "fail";
          await deliver(mail);
          const [held] = await listHeldEmails(ana.userId, orgId, ana.email);
          assert.ok(held);
          assert.equal((await decide(cookie, held.token)).status, 200);
          assert.equal((await decide(cookie, held.token)).status, 410);
          while (pending.length) await Promise.all(pending.splice(0));
        };
        const mail = incoming(ana.email, "run tool confirm");
        await confirm(mail);
        await waitFor(start + 1);
        const card = sent[start]!;
        assert.equal(card.subject, "Re: " + mail.subject);
        assert.equal(card.headers["In-Reply-To"], mail.message_id);
        assert.equal(card.headers.References, mail.message_id);
        const token = /\/approvals\/([\w-]+)/.exec(card.text)![1]!;
        const reply = incoming(ana.email, option, { "In-Reply-To": deliveredIds.get(card)! });
        if (via === "reply") await confirm(reply);
        else assert.equal((await post(token, cookie, option)).status, 200);
        await waitFor(start + 2);
        const result = sent.at(-1)!;
        assert.equal(result.subject, "Re: " + mail.subject);
        assert.equal(result.headers["In-Reply-To"], via === "reply" ? reply.message_id : mail.message_id);
        assert.ok(result.headers.References?.includes(mail.message_id));
        assert.equal((await readEmailApproval(token))?.outcome, option === "approve" ? "approved" : "denied");
        assert.equal(executed.length, prior + Number(option === "approve"));
        // Isolate the independent cases from the five-in-ten-minutes intake limit.
        await db.execute(sql`UPDATE chat_state_cache SET updated_at = now() - interval '11 minutes'
          WHERE key_prefix = ${"openwaka:email-confirm:" + ana.userId}`);
      });
    }
  }

  it("executes only once when a reply races a click and the webhook repeats", async () => {
    const start = sent.length, prior = executed.length;
    const cookie = await signIn(ana.email);
    const mail = incoming(ana.email, "run tool confirm");
    await deliver(mail);
    await waitFor(start + 1);
    const card = sent[start]!;
    const token = /\/approvals\/([\w-]+)/.exec(card.text)![1]!;
    const reply = incoming(ana.email, "approve", { "In-Reply-To": deliveredIds.get(card)!, References: mail.message_id });
    const [response] = await Promise.all([post(token, cookie, "approve"), deliver(reply), deliver(reply)]);
    assert.ok([200, 409].includes(response.status), response.status + " " + await response.text());
    await waitFor(start + 2);
    assert.equal((await readEmailApproval(token))?.outcome, "approved");
    assert.equal(executed.length, prior + 1);
  });

  it("uses References if the provider has no sent Message-ID yet", async () => {
    const start = sent.length, prior = executed.length;
    const mail = incoming(ana.email, "run tool confirm");
    try {
      hideSentId = true;
      await deliver(mail);
      await waitFor(start + 1);
    } finally {
      hideSentId = false;
    }
    const card = sent[start]!;
    const mid = deliveredIds.get(card)!;
    await deliver(incoming(ana.email, "approve", { "In-Reply-To": mid, References: mail.message_id + " " + mid }));
    await waitFor(start + 2);
    assert.equal(executed.length, prior + 1);
    assert.equal(sent.at(-1)!.subject, "Re: " + mail.subject);
  });

  it("confirms five held messages without another notice until new mail arrives", async () => {
    const cookie = await signIn(reader.email);
    const list = () => listHeldEmails(reader.userId, orgId, reader.email);
    const hold = (text: string) => deliver({ ...incoming(reader.email, text), authentication: { dmarc: "fail" } });
    const start = notices.length;
    for (let i = 0; i < 5; i++) await hold("review " + i);
    const rows = await list();
    assert.equal(rows.length, 5);
    assert.equal(notices.length, start + 1);
    for (const { token } of rows) {
      assert.equal((await decide(cookie, token)).status, 200);
      while (pending.length) await Promise.all(pending.splice(0));
    }
    assert.deepEqual(await list(), []);
    assert.equal(notices.length - start - 1, 0);
    // Move past the five-in-ten-minutes intake cap, still inside the notice window.
    await db.execute(sql`UPDATE chat_state_cache SET updated_at = now() - interval '11 minutes'
      WHERE key_prefix = ${"openwaka:email-confirm:" + reader.userId}`);
    await hold("new arrival");
    assert.equal((await list()).length, 1);
    assert.equal(notices.length, start + 2);
  });

  it("dispatches once and waits for new mail after concurrent confirmations", async t => {
    const cookie = await signIn(ben.email), other = await signIn(ana.email);
    const start = sent.length, prior = executed.length, before = turns.length, files = downloads.length;
    const mail = incoming(ben.email, "run tool once", {
      "Authentication-Results": "mx.resend.com; dkim=pass header.d=example.com; spf=pass smtp.mailfrom=example.com",
      "Return-Path": ben.email,
    });
    Object.assign(mail, {
      authentication: { dmarc: "fail", spf: "pass", dkim: "pass" },
      raw: { download_url: "https://raw.example.test/unavailable" },
    });
    mail.attachments.push({ id: randomUUID(), filename: "held.txt", content_type: "text/plain", download_url: origin + "/files/held.txt" });
    const events = captureProductEvents(t);
    const noticeCount = notices.length;
    const copy = { ...mail, id: randomUUID() };
    await Promise.all([deliver(mail), deliver(mail), deliver(copy)]);
    const held = await events.next();
    assert.equal(held.event, "waka_email_confirmation");
    assert.equal(held.properties.outcome, "held");
    assert.ok(!JSON.stringify(held).includes(mail.text) && !JSON.stringify(held).includes(ben.email));
    await events.none();
    const list = () => listHeldEmails(ben.userId, orgId, ben.email);
    const rows = await list();
    assert.equal(rows.length, 1);
    const { token } = rows[0]!;
    assert.equal(rows[0]?.preview, mail.text);
    assert.deepEqual(await listHeldEmails(ana.userId, orgId, ana.email), []);
    assert.equal((await decide("", token)).status, 401);
    assert.equal((await decide(other, token)).status, 410);
    assert.equal((await decide(cookie, token, "confirm", secondOrg)).status, 410);
    assert.equal(notices.length, noticeCount + 1);
    const notice = notices.at(-1)!;
    assert.deepEqual(Object.keys(notice).sort(), ["from", "html", "subject", "text", "to"]);
    assert.deepEqual(notice.to, [ben.email]);
    assert.equal(notice.from, "Setall <noreply@example.test>");
    assert.ok(notice.text.endsWith("https://example.com/channels?org=" + orgId));
    for (const privateValue of [mail.id, copy.id, mail.message_id, mail.subject, mail.text, "held.txt", token]) {
      assert.ok(!JSON.stringify(notice).includes(privateValue));
    }
    // Either provider ID can win the race for the shared Message-ID. Change the one we actually held.
    const retained = await findHeldEmail(ben.userId, orgId, token);
    assert.ok(retained);
    const original = inbox.get(retained.mail.id)!;
    assert.ok(original === mail || original === copy);
    inbox.set(original.id, { ...original, text: "changed" });
    assert.equal((await decide(cookie, token)).status, 410);
    while (pending.length) await Promise.all(pending.splice(0));
    inbox.set(original.id, original);
    assert.deepEqual([sent.length, executed.length, turns.length, downloads.length], [start, prior, before, files]);
    // A duplicate can also return 410 after the held row was consumed.
    const duplicate = { ...incoming(ben.email, "duplicate"), authentication: { dmarc: "fail" } };
    await deliver(duplicate);
    assert.equal((await events.next()).properties.outcome, "held");
    assert.ok(await claimInboundEmailDedup(duplicate.id, duplicate.message_id));
    const duplicateRow = (await list()).find(row => row.preview === "duplicate")!;
    assert.equal((await decide(cookie, duplicateRow.token)).status, 410);
    for (const text of ["waiting", "also waiting"]) {
      await deliver({ ...incoming(ben.email, text), authentication: { dmarc: "fail" } });
      assert.equal((await events.next()).properties.outcome, "held");
    }
    assert.equal(notices.length, noticeCount + 1);
    const results = await Promise.all([decide(cookie, token), decide(cookie, token)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 410]);
    while (pending.length) await Promise.all(pending.splice(0));
    await waitFor(start + 1);
    assert.equal(notices.length, noticeCount + 1);
    assert.equal(executed.length, prior + 1);
    assert.equal(turns.length, before + 2);
    assert.match(turns.at(-1)!, /run tool once/);
    const delivered = [];
    for await (const event of runtime.session(executed.at(-1)!).stream({ follow: false })) {
      if (event.type === "delivery.consumed") delivered.push(...event.data.parts.filter(part => part.kind === "file"));
    }
    assert.equal(delivered.length, 1);
    assert.deepEqual(sent.at(-1)?.to, [ben.email]);
    assert.equal((await events.next()).properties.outcome, "confirmed");
    await deliver(mail);
    assert.deepEqual((await list()).map(row => row.preview).sort(), ["also waiting", "waiting"]);
    assert.equal((await decide(cookie, token)).status, 410);
    assert.equal(notices.length, noticeCount + 1);
    await deliver({ ...incoming(ben.email, "later"), authentication: { dmarc: "fail" } });
    assert.equal((await list()).length, 3);
    assert.equal(notices.length, noticeCount + 2);
    assert.deepEqual(notices.at(-1), notice);
    assert.equal(executed.length, prior + 1);
  });

  it("keeps a request after failed notice, original, attachment list or file reads and dispatches once on retry", async t => {
    t.after(() => { unavailablePath = undefined; });
    await db.update(tables.user).set({ locale: "zh" }).where(eq(tables.user.id, reviewer.userId));
    const cookie = await signIn(reviewer.email);
    const list = () => listHeldEmails(reviewer.userId, orgId, reviewer.email);
    const start = sent.length, prior = executed.length, before = turns.length, files = downloads.length, count = notices.length;
    const mail = incoming(reviewer.email, "run tool after retry", { "Reply-To": ben.email });
    mail.authentication.dmarc = "fail";
    mail.cc.push(ana.email);
    mail.attachments.push({ id: randomUUID(), filename: "retry.txt", content_type: "text/plain", download_url: origin + "/files/retry.txt" });
    unavailablePath = "/emails";
    await deliver(mail);
    const [held] = await list();
    assert.ok(held);
    assert.equal(notices.length, count + 1);
    assert.deepEqual(notices.at(-1)?.to, [reviewer.email]);
    assert.match(notices.at(-1)!.text, /如果不是你发的/);
    const path = "/emails/receiving/" + mail.id;
    for (const failure of [path, path + "/attachments", "/files/retry.txt"]) {
      unavailablePath = failure;
      assert.equal((await decide(cookie, held.token)).status, 503);
      assert.deepEqual(await list(), [held]);
      assert.deepEqual([sent.length, executed.length, turns.length], [start, prior, before]);
    }
    unavailablePath = undefined;
    await deliver({ ...incoming(reviewer.email, "during retry"), authentication: { dmarc: "fail" } });
    assert.equal(notices.length, count + 1);
    const extra = (await list()).find(row => row.token !== held.token)!;
    assert.equal((await decide(cookie, extra.token, "dismiss")).status, 200);
    assert.equal((await decide(cookie, held.token)).status, 200);
    assert.equal((await decide(cookie, held.token)).status, 410);
    while (pending.length) await Promise.all(pending.splice(0));
    await waitFor(start + 1);
    assert.equal(executed.length, prior + 1);
    assert.equal(downloads.length, files + 1);
    assert.deepEqual(await list(), []);
    assert.equal(notices.length, count + 1);
    await deliver({ ...incoming(reviewer.email, "another"), authentication: { dmarc: "fail" } });
    assert.equal(notices.length, count + 2);
    const { rows } = await db.execute<{ hours: number }>(sql`
      SELECT round(extract(epoch from (expires_at - updated_at))/3600)::int as hours
      FROM chat_state_cache WHERE key_prefix = 'openwaka:email-confirm-notice' AND cache_key = ${reviewer.userId}
    `);
    assert.equal(rows[0]?.hours, 24);
    await db.execute(sql`UPDATE chat_state_cache SET expires_at = now()
      WHERE key_prefix = 'openwaka:email-confirm-notice' AND cache_key = ${reviewer.userId}`);
    await deliver({ ...incoming(reviewer.email, "after expiry"), authentication: { dmarc: "fail" } });
    assert.equal(notices.length, count + 3);
  });

  it("limits bursts per member, allows dismissal and expires without a turn or reply", async () => {
    const start = sent.length, before = turns.length;
    await saveDefaultEmailOrg(ana.userId, orgId);
    const cookie = await signIn(ana.email);
    const list = () => listHeldEmails(ana.userId, orgId, ana.email);
    await deliver({ ...incoming(ana.email, "expired"), created_at: new Date(Date.now() - 90_000_000).toISOString(),
      authentication: { dmarc: "fail" } });
    assert.deepEqual(await list(), []);
    const noticeCount = notices.length;
    await Promise.all(Array.from({ length: 8 }, () => deliver({ ...incoming(ana.email, "review"), authentication: { dmarc: "gray" } })));
    const rows = await list();
    assert.equal(rows.length, 5);
    assert.equal(notices.length, noticeCount + 1);
    assert.deepEqual(notices.at(-1)?.to, [ana.email]);
    await saveDefaultEmailOrg(ana.userId, secondOrg);
    assert.deepEqual(await list(), []);
    assert.equal((await decide(cookie, rows[0]!.token)).status, 410);
    await saveDefaultEmailOrg(ana.userId, orgId);
    assert.equal((await decide(cookie, rows[0]!.token, "dismiss")).status, 200);
    assert.equal((await decide(cookie, rows[0]!.token)).status, 410);
    await db.execute(sql`UPDATE chat_state_cache SET expires_at = now() WHERE key_prefix = ${"openwaka:email-confirm:" + ana.userId}`);
    assert.equal((await decide(cookie, rows[1]!.token)).status, 410);
    assert.deepEqual(await list(), []);
    await deliver({ ...incoming(ana.email, "still limited"), authentication: { dmarc: "fail" } });
    assert.equal((await list()).length, 1);
    assert.equal(notices.length, noticeCount + 1);
    assert.deepEqual([sent.length, turns.length], [start, before]);
  });

});
