import { DELETE as unlinkTelegram, POST as linkTelegram } from "@/app/api/orgs/[orgId]/channels/telegram/route";
import { db, hashWhatsappBindCode, recordWhatsappCountryStatus, requireRow, startTelegramBinding, startWhatsappBinding, tables, whatsappKeyPrefix, whereSql } from "@waka/db";

import { eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { DELETE, GET, POST } from "../../app/api/orgs/[orgId]/channels/whatsapp/route";
import { readSetupProgress } from "./setup-api";
import { listMemberChatApps } from "./team-api";
import { listChannelsForOrg } from "./channels-api";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";

const tag = randomUUID().slice(0, 8);
const orgId = randomUUID();
const memberUser = randomUUID();
const otherUser = randomUUID();
const outsider = randomUUID();
const settings = {
  WHATSAPP_DISPLAY_NUMBER: "+1 (555) 000-1111",
  WHATSAPP_PHONE_NUMBER_ID: "1000001",
  WHATSAPP_AI_EXEMPT_ORGS: "",
  WHATSAPP_ACCESS_TOKEN: "test-token",
  WHATSAPP_APP_SECRET: "test-secret",
  WHATSAPP_VERIFY_TOKEN: "test-verify-token",
};
const saved = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));

function params() {
  return { params: Promise.resolve({ orgId }) };
}

function request(method: string) {
  return new Request(`http://localhost/api/orgs/${orgId}/channels/whatsapp`, { method });
}

async function as(userId: string) {
  setSessionResolverForTests(async () => userId);
}

before(async () => {
  Object.assign(process.env, settings);
  for (const id of [memberUser, otherUser, outsider]) {
    await db.insert(tables.user).values({ id, name: "User", emailVerified: id === memberUser, email: `${id}@example.com` });
  }
  await db.insert(tables.organization).values({ id: orgId, name: "WA link org", slug: `wa-link-${tag}` });
  await db.insert(tables.member).values({ id: randomUUID(), organizationId: orgId, userId: memberUser, role: "member" });
  await db.insert(tables.member).values({ id: randomUUID(), organizationId: orgId, userId: otherUser, role: "admin" });
});

after(async () => {
  for (const key of Object.keys(settings)) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  setSessionResolverForTests();
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  await db.delete(tables.user).where(inArray(tables.user.id, [memberUser, otherUser, outsider]));
  await db.$client.end();
});

describe("whatsapp link route", { concurrency: 1 }, () => {
  it("gives a member their own code and a wa.me link, and keeps only its hash", async () => {
    await as(outsider);
    assert.equal((await POST(request("POST"), params())).status, 404);

    await as(memberUser);
    const started = await POST(request("POST"), params());
    assert.equal(started.status, 200);
    const body = (await started.json()) as { code: string; expiresAt: string; link: string };
    assert.match(body.code, /^WAKA(?:-[0-9A-Z]{4}){4}$/);
    assert.equal(body.link, `https://wa.me/15550001111?text=${encodeURIComponent(body.code)}`);
    const row = await db.query.whatsappBinding.findFirst({ where: { member: { organizationId: orgId, userId: memberUser } } }).then(requireRow);
    assert.equal(row.codeHash, hashWhatsappBindCode(body.code));
    assert.equal(JSON.stringify(row).includes(body.code), false);

    const status = (await (await GET(request("GET"), params())).json()) as { available: boolean; linked: boolean; pendingUntil: string; openUrl: string | null };
    assert.deepEqual(status, { available: true, regionRestricted: true, linked: false, aiChatAvailable: null, blockedCountries: [], linkedAt: null, pendingUntil: body.expiresAt, openUrl: null });

    // An admin sees only their own link, not the member's.
    await as(otherUser);
    for (const start of [POST, linkTelegram]) {
      const denied = await start(request("POST"), params());
      assert.equal(denied.status, 403);
      assert.deepEqual(await denied.json(), { error: "email_verification_required" });
    }
    const adminView = (await (await GET(request("GET"), params())).json()) as { pendingUntil: string | null };
    assert.equal(adminView.pendingUntil, null);
    assert.deepEqual(await (await DELETE(request("DELETE"), params())).json(), { removed: false });

    await as(memberUser);
    assert.deepEqual(await (await DELETE(request("DELETE"), params())).json(), { removed: true });
    assert.equal(await db.$count(tables.whatsappBinding, whereSql("whatsappBinding", { member: { organizationId: orgId } })), 0);
  });

  it("shows a member connected only through the number they linked with, and shows a changed or unknown number as not connected", async () => {
    await as(memberUser);
    const memberRow = await db.query.member.findFirst({ where: { organizationId: orgId, userId: memberUser }, columns: { id: true } }).then(requireRow);
    const status = async () => (await (await GET(request("GET"), params())).json()) as { linked: boolean; regionRestricted: boolean; aiChatAvailable: boolean | null; linkedAt: string | null; openUrl: string | null };
    // Brazilian number (+55) is eligible for AI chat under region restrictions.
    const waUserId = `55119${String(Date.now()).slice(-8)}`;
    // Linked through the Cloud display number (+1 555 000 1111).
    await db.delete(tables.whatsappBinding).where(eq(tables.whatsappBinding.memberId, memberRow.id));
    await db.insert(tables.whatsappBinding).values({ memberId: memberRow.id, waUserId, boundAt: new Date(), teamNumber: "15550001111" });
    const actor = { organizationId: orgId, userId: memberUser };
    async function checkCurrentLink(expected: boolean) {
      const [{ channels }, setup, { members }] = await Promise.all([listChannelsForOrg(actor), readSetupProgress(actor), listMemberChatApps(actor)]);
      assert.equal(channels.some((channel) => channel.platform === "whatsapp" && channel.phase === "connected"), expected);
      assert.equal(setup.linked.includes("whatsapp"), expected);
      assert.equal(members.find((row) => row.userId === memberUser)?.whatsapp, expected);
    }
    await checkCurrentLink(true);
    const linkedStatus = await status();
    assert.equal(linkedStatus.linked, true);
    assert.equal(linkedStatus.aiChatAvailable, true);
    assert.equal(linkedStatus.openUrl, "https://wa.me/15550001111");
    const listed = await listChannelsForOrg({ organizationId: orgId, userId: memberUser, role: "member" });
    assert.equal(listed.channels[0]?.openUrl, "https://wa.me/15550001111");
    // The deployment moves to another number: the same link is not connected.
    process.env.WHATSAPP_DISPLAY_NUMBER = "+1 202 555 0123";
    try {
      assert.deepEqual(await status(), { available: true, regionRestricted: true, linked: false, aiChatAvailable: null, blockedCountries: [], linkedAt: null, pendingUntil: null, openUrl: null });
      await checkCurrentLink(false);
      // A link recorded before numbers were stored is not connected either.
      await db
        .update(tables.whatsappBinding)
        .set({ teamNumber: null })
        .where(eq(tables.whatsappBinding.memberId, memberRow.id))
        .returning()
        .then(([row]) => requireRow(row));
      assert.equal((await status()).linked, false);
      await checkCurrentLink(false);
      // Linking through the current number connects it.
      await db
        .update(tables.whatsappBinding)
        .set({ teamNumber: "12025550123" })
        .where(eq(tables.whatsappBinding.memberId, memberRow.id))
        .returning()
        .then(([row]) => requireRow(row));
      await checkCurrentLink(true);
      const movedStatus = await status();
      assert.equal(movedStatus.linked, true);
      assert.equal(movedStatus.openUrl, "https://wa.me/12025550123");
      // A region-restricted number (+1 US) stays linked and manageable, but omits openUrl on both endpoints.
      const savedRestriction = process.env.WHATSAPP_AI_REGION_RESTRICTION;
      delete process.env.WHATSAPP_AI_REGION_RESTRICTION;
      try {
        await db
          .update(tables.whatsappBinding)
          .set({ waUserId: `1202555${String(Date.now()).slice(-4)}` })
          .where(eq(tables.whatsappBinding.memberId, memberRow.id))
          .returning()
          .then(([row]) => requireRow(row));
        const restricted = await status();
        assert.equal(restricted.linked, true);
        assert.equal(restricted.aiChatAvailable, false);
        assert.equal(restricted.openUrl, null);
        const restrictedList = await listChannelsForOrg({ organizationId: orgId, userId: memberUser, role: "member" });
        assert.equal(restrictedList.channels[0]?.phase, "connected");
        assert.equal(restrictedList.channels[0]?.canManage, true);
        assert.equal(restrictedList.channels[0]?.openUrl, null);
        process.env.WHATSAPP_AI_EXEMPT_ORGS = orgId;
        const exempt = await status();
        assert.equal(exempt.regionRestricted, false);
        assert.equal(exempt.aiChatAvailable, true);
        assert.equal(exempt.openUrl, "https://wa.me/12025550123");
        const exemptList = await listChannelsForOrg({ organizationId: orgId, userId: memberUser, role: "member" });
        assert.equal(exemptList.channels[0]?.openUrl, exempt.openUrl);
      } finally {
        if (savedRestriction === undefined) delete process.env.WHATSAPP_AI_REGION_RESTRICTION;
        else process.env.WHATSAPP_AI_REGION_RESTRICTION = savedRestriction;
      }
      delete process.env.WHATSAPP_DISPLAY_NUMBER;
      await checkCurrentLink(false);
    } finally {
      process.env.WHATSAPP_DISPLAY_NUMBER = "+1 (555) 000-1111";
      await db.delete(tables.whatsappBinding).where(eq(tables.whatsappBinding.memberId, memberRow.id));
    }
  });

  it("tells a member which countries WhatsApp refuses, and once linked only whether theirs is one", async (t) => {
    const phoneNumberId = settings.WHATSAPP_PHONE_NUMBER_ID;
    t.after(() => db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, whatsappKeyPrefix(phoneNumberId))));
    const report = (country: string, status: "refused" | "sent" | "arrived", at = Date.now()) =>
      recordWhatsappCountryStatus({ phoneNumberId, country, messageId: country + tag, status, at: new Date(at) });
    const read = async () => (await GET(request("GET"), params())).json() as Promise<{ error?: string; linked?: boolean; blockedCountries?: string[] }>;
    const start = Date.now() - 10_000;
    await report("BR", "refused", start);
    await report("ID", "refused", start);

    await as(outsider);
    assert.deepEqual(await read(), { error: "not_found" });
    await as("");
    assert.deepEqual(await read(), { error: "unauthorized" });

    await as(memberUser);
    assert.deepEqual((await read()).blockedCountries, ["BR", "ID"]);
    const { id: memberId } = await db.query.member.findFirst({ where: { organizationId: orgId, userId: memberUser }, columns: { id: true } }).then(requireRow);
    t.after(() => db.delete(tables.whatsappBinding).where(eq(tables.whatsappBinding.memberId, memberId)));
    const link = async (waUserId: string) => {
      await db.delete(tables.whatsappBinding).where(eq(tables.whatsappBinding.memberId, memberId));
      await db.insert(tables.whatsappBinding).values({ memberId, waUserId, boundAt: new Date(), teamNumber: "15550001111" });
    };
    const digits = String(Date.now()).slice(-8);
    await link(`3519${digits}`);
    assert.deepEqual((await read()).blockedCountries, []);
    await link(`55119${digits}`);
    assert.deepEqual((await read()).blockedCountries, ["BR"]);
    await report("BR", "sent");
    await report("BR", "arrived");
    assert.deepEqual((await read()).blockedCountries, []);

    // The page still works when the blocks cannot be read.
    t.mock.method(console, "warn", () => {});
    t.mock.method(db, "execute", async () => { throw new Error("unavailable"); });
    const { linked, blockedCountries } = await read();
    assert.deepEqual({ linked, blockedCountries }, { linked: true, blockedCountries: [] });
  });

  it("reports a disconnect only for a linked account, whatever the current number, not for an unused code", async (t) => {
    await as(memberUser);
    const events = captureProductEvents(t);
    const memberId = (await db.query.member.findFirst({ where: { organizationId: orgId, userId: memberUser } }).then(requireRow)).id;
    for (const [channel, start, unlink] of [["whatsapp", startWhatsappBinding, DELETE], ["telegram", startTelegramBinding, unlinkTelegram]] as const) {
      await start(memberId);
      assert.equal((await unlink(request("DELETE"), params())).status, 200);
      await events.none();
      const boundAt = new Date();
      if (channel === "whatsapp") await db.insert(tables.whatsappBinding).values({ memberId, waUserId: `5511${Date.now()}`, teamNumber: "19998887777", boundAt });
      else await db.insert(tables.telegramBinding).values({ memberId, telegramUserId: randomUUID(), boundAt });
      assert.equal((await unlink(request("DELETE"), params())).status, 200);
      const sent = await events.next();
      assert.deepEqual([sent.event, sent.distinct_id], ["waka_channel_disconnected", memberUser]);
      assert.deepEqual(ownProperties(sent), { source: "web", product: "waka", org_id: orgId, channel });
    }
  });

  it("refuses new codes when a deployment credential is missing", async () => {
    delete process.env.WHATSAPP_APP_SECRET;
    await as(memberUser);
    const refused = await POST(request("POST"), params());
    assert.equal(refused.status, 403);
    assert.deepEqual(await refused.json(), { error: "whatsapp_unavailable" });
    const status = (await (await GET(request("GET"), params())).json()) as { available: boolean };
    assert.equal(status.available, false);
    process.env.WHATSAPP_APP_SECRET = settings.WHATSAPP_APP_SECRET;
  });
});
