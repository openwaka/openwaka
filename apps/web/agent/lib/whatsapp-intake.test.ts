import { db, requireRow, startWhatsappBinding, tables, whatsappMemberOf } from "@waka/db";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { resolveWhatsappInputAuth } from "./whatsapp-auth";
import { isWhatsappMoveReply, whatsappIntake } from "./whatsapp-intake";
import { linkedWelcome } from "./chat-link-copy";
import { keepFirstQuestion, takeFirstQuestion } from "./first-question";

process.env.CHANNEL_SECRET_KEY = "whatsapp-intake-tests-only";
const tag = randomUUID().slice(0, 8);
const orgId = randomUUID();
const userId = randomUUID();
const memberId = randomUUID();
const ENV: NodeJS.ProcessEnv = { NODE_ENV: "test", BETTER_AUTH_URL: "https://waka.example", WHATSAPP_DISPLAY_NUMBER: "+1 555 000 1111", OOMOL_PROJECT_API_KEY: "" };
// A Brazilian and a Portuguese number are in Meta's WhatsApp AI markets; a US number is not.
const BR = `5511${Date.now().toString().slice(-9)}`;
const PT = `3519${Date.now().toString().slice(-8)}`;
const US = `1415${Date.now().toString().slice(-7)}`;

before(async () => {
  await db.insert(tables.user).values({ id: userId, name: "Ana", emailVerified: true, email: `${userId}@example.com` });
  await db.insert(tables.organization).values({ id: orgId, name: "  Padaria   Boa ", slug: `wa-intake-${tag}` });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
});

after(async () => {
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  await db.delete(tables.user).where(eq(tables.user.id, userId));
  await db.$client.end();
});

describe("whatsapp intake", { concurrency: 1 }, () => {
  it("sends an unlinked sender the sign-in link, in Portuguese for Brazil, and nothing without a web address", async () => {
    assert.deepEqual(await whatsappIntake({ waUserId: PT, text: "hello", env: ENV }), {
      kind: "reply",
      reason: "not_linked",
      text: "To chat with Waka, sign in or create an account and link your WhatsApp:\nhttps://waka.example/login?next=%2Fchannels%3Fconnect%3Dwhatsapp",
    });
    const oldCode = await whatsappIntake({ waUserId: PT, text: "LOGIN-7K2M-Q9XD", env: ENV });
    assert.equal(oldCode.kind === "reply" && oldCode.reason, "not_linked");
    const br = await whatsappIntake({ waUserId: BR, text: "oi", env: ENV });
    assert.equal(br.kind === "reply" && br.text.split("\n")[0], "Para conversar com o Waka, entre ou crie sua conta e vincule seu WhatsApp:");
    assert.deepEqual(await whatsappIntake({ waUserId: PT, text: "hello", env: { NODE_ENV: "test", WHATSAPP_DISPLAY_NUMBER: "15550001111" } }), { kind: "ignore" });
  });

  it("sends a sender outside the WhatsApp AI markets the availability notice", async () => {
    assert.deepEqual(await whatsappIntake({ waUserId: US, text: "hello", env: ENV }), {
      kind: "reply",
      reason: "region_unavailable",
      text: "WhatsApp AI chat is unavailable for this number. Visit Open Waka to choose another chat app.\nhttps://waka.example/channels",
    });
  });

  it("links the account that sends a code, once, then starts turns as that member", async (t) => {
    const events = captureProductEvents(t);
    const { code } = await startWhatsappBinding(memberId);
    assert.deepEqual(await whatsappIntake({ waUserId: BR, text: `  ${code.toLowerCase()} `, env: ENV }), {
      kind: "reply",
      reason: "linked",
      welcome: { orgId, userId },
      text: linkedWelcome["pt-BR"]("Padaria Boa"),
    });
    assert.deepEqual(await whatsappMemberOf(BR), { memberId, organizationId: orgId, userId });
    assert.equal((await db.query.whatsappBinding.findFirst({ where: { memberId } }).then(requireRow)).teamNumber, "15550001111");

    const again = await whatsappIntake({ waUserId: BR, text: code, env: ENV });
    assert.deepEqual(again, { kind: "reply", reason: "link_invalid", text: "Este código expirou ou é inválido. Gere outro no Waka.\nhttps://waka.example/login?next=%2Fchannels%3Fconnect%3Dwhatsapp" });

    assert.deepEqual(await whatsappIntake({ waUserId: BR, text: "quanto vendi ontem?", env: ENV }), {
      kind: "turn",
      member: { memberId, organizationId: orgId, userId },
    });
    const connected = await events.next();
    assert.deepEqual([connected.event, connected.distinct_id], ["waka_channel_connected", userId]);
    assert.deepEqual(ownProperties(connected), { source: "agent", product: "waka", org_id: orgId, channel: "whatsapp" });
    await events.none();
  });

  it("connects a linked member through the current number when it changed", async () => {
    const env = { ...ENV, WHATSAPP_DISPLAY_NUMBER: "+1 555 000 2222" };
    assert.equal((await whatsappIntake({ waUserId: BR, text: "hi", env })).kind, "turn");
    assert.equal((await db.query.whatsappBinding.findFirst({ where: { memberId } }).then(requireRow)).teamNumber, "15550002222");
  });

  it("shows both teams and the destination email and requires the sender's explicit move confirmation", async (t) => {
    const other = randomUUID();
    const email = other + "@example.com";
    await db.insert(tables.user).values({ id: other, email, name: "Beatriz", emailVerified: false });
    await db.insert(tables.organization).values({ id: other, name: "Cafe", slug: other });
    await db.insert(tables.member).values({ id: other, organizationId: other, userId: other, role: "member" });
    t.after(async () => {
      await db.delete(tables.organization).where(eq(tables.organization.id, other));
      await db.delete(tables.user).where(eq(tables.user.id, other));
    });
    const send = (text: string) => whatsappIntake({ text, waUserId: BR, env: ENV });
    const code = (await startWhatsappBinding(other)).code;
    const denied = await send(code);
    assert.ok(denied.kind === "reply" && denied.reason === "email_verification_required");
    await db.update(tables.user).set({ emailVerified: true }).where(eq(tables.user.id, other));
    const prompt = await send(code);
    assert.ok(prompt.kind === "reply" && prompt.reason === "confirmation_required");
    for (const part of ["Padaria", "Cafe", email, "CONFIRMAR"]) assert.ok(prompt.text.includes(part));
    assert.equal((await whatsappMemberOf(BR))?.memberId, memberId);
    const otherSender = await whatsappIntake({ text: "CONFIRM MOVE", waUserId: PT, env: ENV });
    assert.ok(otherSender.kind === "reply" && otherSender.reason !== "linked");
    await send("取消迁移");
    await send("CONFIRM MOVE");
    assert.equal((await whatsappMemberOf(BR))?.memberId, memberId);
    await send(code);
    await db.update(tables.verification).set({ expiresAt: new Date(0) }).where(eq(tables.verification.id, "rebind:whatsapp:" + BR));
    await send("确认迁移");
    assert.equal((await whatsappMemberOf(BR))?.memberId, memberId);
    await send(code);
    const confirmed = await send("confirmar");
    assert.ok(confirmed.kind === "reply" && confirmed.reason === "linked");
    assert.equal((await whatsappMemberOf(BR))?.memberId, other);
  });

  it("offers the question in the team the sender moves to, and closes the first team's offer when it asks about the move", async (t) => {
    const other = randomUUID();
    await db.insert(tables.user).values({ id: other, email: other + "@example.com", name: "Beatriz", emailVerified: true });
    await db.insert(tables.organization).values({ id: other, name: "Cafe", slug: other });
    await db.insert(tables.member).values({ id: other, organizationId: other, userId: other, role: "member" });
    t.after(async () => {
      await db.delete(tables.organization).where(eq(tables.organization.id, other));
      await db.delete(tables.user).where(eq(tables.user.id, other));
    });
    const waUserId = `3518${Date.now().toString().slice(-8)}`;
    const send = async (text: string) => {
      const reply = await whatsappIntake({ text, waUserId, env: ENV });
      assert.ok(reply.kind === "reply");
      return reply;
    };
    const press = (team: { memberId: string; organizationId: string; userId: string }, offerId: string) =>
      takeFirstQuestion("whatsapp", waUserId, { member: async () => team, locale: "en" }, { offerId, yes: true });
    await keepFirstQuestion("whatsapp", waUserId, "Which orders are late?", false);
    const first = await send((await startWhatsappBinding(memberId)).code);
    assert.equal(first.offer?.text, 'Linked to Padaria Boa. You wrote: "Which orders are late?". Shall I go on with it now?');
    assert.equal(first.text, first.offer.text + "\nReply YES to do it now, or NO to skip it.");
    assert.deepEqual(first.welcome, { orgId, userId });
    assert.equal((await send((await startWhatsappBinding(other)).code)).reason, "confirmation_required");
    const from = { memberId, organizationId: orgId, userId }, to = { memberId: other, organizationId: other, userId: other };
    const closed = await press(from, first.offer.id);
    assert.ok(closed && closed !== "early" && "reply" in closed && closed.used);
    const second = await send("CONFIRM MOVE");
    assert.match(second.offer?.text ?? "", /^Linked to Cafe\. You wrote: "Which orders are late\?"/);
    const run = await press(to, second.offer!.id);
    assert.ok(run && run !== "early" && "run" in run && run.run === "Which orders are late?");
  });

  it("knows a move reply in every language, so none is kept as a question", () => {
    for (const text of ["confirm move", " CANCEL MOVE ", "确认迁移", "取消迁移", "Confirmar", "cancelar"]) assert.ok(isWhatsappMoveReply(text), text);
    assert.ok(!isWhatsappMoveReply("cancelar o pedido 12"));
  });

  it("links a sender outside the AI markets but still answers with the notice, never a turn", async () => {
    const { code } = await startWhatsappBinding(memberId);
    // Also when a question waits: Waka cannot answer it here.
    await keepFirstQuestion("whatsapp", US, "Which orders are late?", false);
    assert.deepEqual(await whatsappIntake({ waUserId: US, text: code, env: ENV }), {
      kind: "reply",
      reason: "linked",
      text: "Your Waka account is linked.\nWhatsApp AI chat is unavailable for this number. Visit Open Waka to choose another chat app.\nhttps://waka.example/channels?org=" + orgId,
    });
    assert.deepEqual(await whatsappMemberOf(US), { memberId, organizationId: orgId, userId });
    const linked = await whatsappIntake({ waUserId: US, text: "hello", env: ENV });
    assert.ok(linked.kind === "reply" && linked.text.endsWith("\nhttps://waka.example/channels?org=" + orgId));
  });

  it("uses the linked team for restricted senders, including business-scoped usernames", async (t) => {
    t.mock.property(process, "env", { ...process.env, ...ENV, WHATSAPP_AI_REGION_RESTRICTION: "true", WHATSAPP_AI_EXEMPT_ORGS: orgId });
    for (const waUserId of ["14155550123", "6581234567", "8613812345678", "SG.ENT.123"]) {
      const hello = () => whatsappIntake({ waUserId, text: "hello" });
      const auth = () => resolveWhatsappInputAuth({ user: { userId: waUserId } });
      const restricted = async () => {
        const response = await hello();
        assert.ok(response.kind === "reply" && response.reason === "region_unavailable");
        assert.equal(await auth(), null);
      };
      await restricted();
      const { code } = await startWhatsappBinding(memberId);
      assert.deepEqual(await whatsappIntake({ waUserId, text: code }), {
        // Before the member picks a language, the welcome follows the number: Chinese for +86, English otherwise.
        kind: "reply", reason: "linked", welcome: { orgId, userId }, text: linkedWelcome[waUserId.startsWith("86") ? "zh" : "en"]("Padaria Boa"),
      });
      assert.deepEqual(await hello(), { kind: "turn", member: { memberId, organizationId: orgId, userId } });
      assert.deepEqual((await auth())?.attributes, { waUserId, orgId, userId, memberId });
      const invalid = await whatsappIntake({ waUserId, text: code });
      assert.ok(invalid.kind === "reply" && invalid.reason === "link_invalid");
      assert.doesNotMatch(invalid.text, /unavailable|暂不支持/);

      process.env.WHATSAPP_AI_EXEMPT_ORGS = orgId + "-other";
      await restricted();
      process.env.WHATSAPP_AI_EXEMPT_ORGS = orgId;
    }
  });

  it("lists active connected tools and enabled MCP servers in the linked welcome", async (t) => {
    await db.insert(tables.connection).values({
      organizationId: orgId,
      provider: "shopify",
      accountLabel: "Padaria Store",
      connectedByUserId: userId,
      connectedAccountId: "ca-wa-shopify",
      providerConfigId: "pc-shopify",
      remoteUserId: orgId,
      remoteProjectId: "proj",
      status: "active",
    });
    const [mcp] = await db.insert(tables.mcpServer).values({
      organizationId: orgId,
      name: "Orders MCP",
      url: "https://mcp.example.test/orders",
      enabled: true,
    }).returning();
    t.after(async () => {
      await db.delete(tables.connection).where(eq(tables.connection.organizationId, orgId));
      if (mcp) await db.delete(tables.mcpServer).where(eq(tables.mcpServer.id, mcp.id));
    });
    const { code } = await startWhatsappBinding(memberId);
    const freshBr = `5511${Date.now().toString().slice(-8)}7`;
    const linked = await whatsappIntake({
      waUserId: freshBr,
      text: code,
      env: { ...ENV, OOMOL_PERSONAL_API_KEY: "test-key" },
    });
    assert.equal(linked.kind, "reply");
    assert.equal(linked.reason, "linked");
    assert.match(linked.text, /Já conectado e pronto para usar: Shopify \(Padaria Store\), Orders MCP/);
    assert.doesNotMatch(linked.text, /Conecte as ferramentas da equipe/);
  });
});
