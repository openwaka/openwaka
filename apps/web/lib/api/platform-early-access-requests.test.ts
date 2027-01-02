import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { GetPlatformEarlyAccessResponseSchema, PlatformEarlyAccessRequestResponseSchema } from "../contracts/platform";
import { COUNTRY_CODES } from "../countries";
import { submitEarlyAccessApplication } from "./early-access";
import { getPlatformEarlyAccess, listPlatformEarlyAccess } from "./platform-early-access";
import { createPlatformEarlyAccessRequest, getPlatformEarlyAccessRequest } from "./platform-early-access-requests";

after(() => db.$client.end());
const DAY = 86_400_000;
const url = "http://localhost/api/platform/early-access/requests";
const environment = { ...process.env, NODE_ENV: "test", VERCEL_ENV: "", WAKA_EARLY_ACCESS_SINCE: "2030-01-01T00:00:00Z", WAKA_PLATFORM_API_TOKEN: "operator", WAKA_APPLICATIONS_TOKEN: "applications" } as NodeJS.ProcessEnv;
const answers = (email: string) => ({ email, company: "Acme Audio", companyKind: "ecommerce", website: "acmeaudio.com", firstTask: "Competitor watch\nHeadphones, sold online",
  contactApp: "WhatsApp", contactHandle: "+14155550142", locale: "en", sourcePage: "console-setup" });
/** What the console asks for besides, sent only by its newer version. */
const more = { role: "other", roleOther: "Research", companySize: "11-50", chatApps: ["Slack", "other"], chatAppsOther: "Lark", tools: ["Shopify", "other"], toolsOther: "Internal tool", targetMarkets: ["DE", "BR", "DE"], region: "SG" };
// The country header describes the service's server, so every request here carries one that must never be stored.
const post = (body: object | string, token = "applications") => createPlatformEarlyAccessRequest(new Request(url, { method: "POST", headers: { authorization: `Bearer ${token}`, "x-vercel-ip-country": "US" }, body: typeof body === "string" ? body : JSON.stringify(body) }));
const get = (email: string, token = "applications") => getPlatformEarlyAccessRequest(new Request(`${url}?${new URLSearchParams({ email })}`, { headers: { authorization: `Bearer ${token}` } }));
const state = async (response: Response) => { assert.equal(response.status, 200); return PlatformEarlyAccessRequestResponseSchema.parse(await response.json()).request; };
const row = async (email: string) => (await db.query.earlyAccessApplication.findFirst({ where: { email } }))!;
const change = (email: string, values: Partial<typeof tables.earlyAccessApplication.$inferInsert>) => db.update(tables.earlyAccessApplication).set(values).where(eq(tables.earlyAccessApplication.email, email));
const reviewed = async (id: string) => GetPlatformEarlyAccessResponseSchema.parse(await (await getPlatformEarlyAccess(new Request("http://localhost", { headers: { authorization: "Bearer operator" } }), id)).json()).application;
/** The public form, which asks for a role, a size and tools, and not for a contact or a website. */
const form = (email: string, given: object = {}, country?: string) => submitEarlyAccessApplication(new Request("http://localhost/api/early-access/apply", { method: "POST", headers: country ? { "x-vercel-ip-country": country } : {}, body: JSON.stringify({
  email, company: "Acme Form", role: "founder", companySize: "1-10", companyKind: "ecommerce", chatApps: ["Slack"], tools: ["Shopify"], firstTask: "Prepare a report", locale: "en", sourcePage: "direct", ...given,
}) }));

test("the applications token sends and follows one email's application, and opens nothing else", async t => {
  t.mock.property(process, "env", { ...environment });
  const email = `${randomUUID()}@example.test`;
  for (const token of ["operator", "wrong", ""]) {
    assert.equal((await post(answers(email), token)).status, 401);
    assert.equal((await get(email, token)).status, 401);
  }
  assert.equal((await listPlatformEarlyAccess(new Request("http://localhost/api/platform/early-access", { headers: { authorization: "Bearer applications" } }))).status, 401);
  for (const off of ["WAKA_EARLY_ACCESS_SINCE", "WAKA_APPLICATIONS_TOKEN"]) {
    process.env = { ...environment, [off]: "" };
    assert.equal((await post(answers(email))).status, 404);
    assert.equal((await get(email)).status, 404);
  }
  process.env = { ...environment };
  assert.equal(await row(email), undefined);
  assert.equal(await state(await get(email)), null);

  const events = captureProductEvents(t);
  assert.deepEqual(await state(await post(answers(email.toUpperCase()))), { status: "pending", claimed: false, contactApp: "WhatsApp" });
  const event = await events.next();
  assert.equal(event.event, "waka_early_access_applied");
  assert.deepEqual(ownProperties(event), { kind: "ecommerce", source_page: "console", source: "web", product: "waka" });
  const saved = await row(email);
  const { id, createdAt, ...stored } = saved;
  assert.ok(Date.now() - createdAt.getTime() < 60_000);
  assert.deepEqual(stored, { ...answers(email), role: "", companySize: "", chatApps: [], tools: [], region: null, targetMarkets: [], status: "pending",
    reviewedAt: null, approvalEmailSentAt: null, tokenHash: null, claimedAt: null, claimedUserId: null, organizationId: null });

  // Reviewers read the contact and the website through the operator's API.
  const review = await reviewed(id);
  assert.deepEqual([review.contactApp, review.contactHandle, review.website, review.region, review.targetMarkets], ["WhatsApp", "+14155550142", "acmeaudio.com", null, []]);

  // Sending it again changes a pending application, and never a decided one.
  assert.equal((await state(await post({ ...answers(email), website: null, contactApp: "Telegram", contactHandle: "@jo_acme" })))?.contactApp, "Telegram");
  assert.deepEqual([(await row(email)).website, (await row(email)).contactHandle], [null, "@jo_acme"]);
  for (const status of ["approved", "declined"] as const) {
    await change(email, { status, reviewedAt: new Date() });
    assert.deepEqual(await state(await post({ ...answers(email), ...more, company: "Changed" })), { status, claimed: false, contactApp: "Telegram" });
    assert.deepEqual(await state(await get(email)), { status, claimed: false, contactApp: "Telegram" });
    const { company, role, region, targetMarkets } = await row(email);
    assert.deepEqual([company, role, region, targetMarkets], ["Acme Audio", "", null, []]);
  }
  await change(email, { status: "approved", reviewedAt: new Date(Date.now() - 400 * DAY), claimedAt: new Date() });
  assert.deepEqual(await state(await get(email)), { status: "approved", claimed: true, contactApp: "Telegram" });
});

test("a connected service can send every answer of the public form and its visitor's country", async t => {
  t.mock.property(process, "env", { ...environment });
  const email = `${randomUUID()}@example.test`;
  const events = captureProductEvents(t);
  // The sender still reads back nothing of the answers.
  assert.deepEqual(await state(await post({ ...answers(email), ...more })), { status: "pending", claimed: false, contactApp: "WhatsApp" });
  assert.deepEqual(ownProperties(await events.next()), { kind: "ecommerce", source_page: "console", source: "web", product: "waka" });
  const expected = { role: "Other: Research", companySize: "11-50", chatApps: ["Slack", "Other: Lark"], tools: ["Shopify", "Other: Internal tool"], targetMarkets: ["DE", "BR"], region: "SG" };
  const saved = await row(email);
  for (const application of [saved, await reviewed(saved.id)]) {
    assert.deepEqual(Object.fromEntries(Object.keys(expected).map(name => [name, application[name as keyof typeof expected]])), expected);
  }
  // Its earlier version, which asks none of this, changes none of it. Neither does a country it does not know.
  for (const given of [{}, { region: null }]) {
    await state(await post({ ...answers(email), ...given }));
    const { role, companySize, chatApps, tools, targetMarkets, region } = await row(email);
    assert.deepEqual({ role, companySize, chatApps, tools, targetMarkets, region }, expected);
  }
  await state(await post({ ...answers(email), targetMarkets: ["global"], region: "xk" }));
  assert.deepEqual([(await row(email)).targetMarkets, (await row(email)).region], [["global"], "XK"]);
  await state(await post({ ...answers(email), targetMarkets: [] }));
  assert.deepEqual([(await row(email)).targetMarkets, (await row(email)).region], [[], "XK"]);
});

test("both ways to apply follow the same rules for tools", async t => {
  t.mock.property(process, "env", { ...environment });
  const earlier = ["Gmail", "Google Calendar", "Outlook", "Google Drive", "Google Sheets", "Notion", "Google Analytics", "GitHub", "Search Console", "Mailchimp", "LinkedIn", "Calendly", "Airtable", "Figma"];
  for (const send of [form, (email: string, given: object) => post({ ...answers(email), ...given })]) {
    const email = `${randomUUID()}@example.test`;
    for (const invalid of [{ tools: ["None of these", "Shopify"] }, { tools: ["Notion", "None of these"] }, { tools: ["None of these", "other"], toolsOther: "Internal tool" },
      { tools: ["none of these"] }, { tools: ["Shopify", "unknown"] }, { tools: ["other"] }, { tools: [] }]) {
      assert.equal((await send(email, invalid)).status, 400, JSON.stringify(invalid));
    }
    assert.equal(await row(email), undefined);
    // Forms opened before the list changed, and services that have not updated, still send the earlier names.
    for (const tools of [["None of these"], earlier, ["Amazon Seller", "NetSuite"]]) {
      assert.equal((await send(email, { tools })).status, 200);
      const saved = await row(email);
      assert.deepEqual([saved.tools, (await reviewed(saved.id)).tools], [tools, tools]);
    }
  }
});

test("invalid applications are refused and store nothing", async t => {
  t.mock.property(process, "env", { ...environment });
  const email = `${randomUUID()}@example.test`;
  for (const invalid of [{ email: "acme" }, { company: "" }, { company: "x".repeat(201) }, { companyKind: "other" }, { website: "https://acmeaudio.com/shop" }, { website: undefined }, { firstTask: " " }, { firstTask: "x".repeat(1001) },
    { contactApp: "Email" }, { contactHandle: "" }, { contactHandle: "a\nb" }, { locale: "fr" }, { status: "approved" },
    { role: "invented" }, { role: "other" }, { companySize: "12" }, { chatApps: [] }, { chatApps: ["other"] }, { chatApps: ["other"], chatAppsOther: " " }, { tools: ["unknown"] }, { tools: ["other"] },
    { targetMarkets: "DE" }, { targetMarkets: null }, { targetMarkets: ["de"] }, { targetMarkets: ["XX"] }, { targetMarkets: ["global", "DE"] }, { targetMarkets: COUNTRY_CODES.slice(0, 51) },
    { region: "" }, { region: "DEU" }, { region: "203.0.113.7" }]) {
    const response = await post({ ...answers(email), ...invalid });
    assert.equal(response.status, 400, JSON.stringify(invalid));
    assert.deepEqual(await response.json(), { error: "invalid_request" });
  }
  assert.equal((await post("{")).status, 400);
  assert.equal((await get("acme")).status, 400);
  assert.equal(await row(email), undefined);
});

test("two sources keep each other's answers while an application is pending, and an expired one leaves nothing behind", async t => {
  t.mock.property(process, "env", { ...environment });
  const email = `${randomUUID()}@example.test`;
  assert.equal((await form(email, { targetMarkets: ["DE", "FR"] }, "BR")).status, 200);
  await state(await post(answers(email)));
  let saved = await row(email);
  assert.deepEqual([saved.region, saved.targetMarkets], ["BR", ["DE", "FR"]]);
  assert.deepEqual([saved.role, saved.companySize, saved.chatApps, saved.tools], ["founder", "1-10", ["Slack"], ["Shopify"]]);
  assert.deepEqual([saved.company, saved.contactHandle, saved.website], ["Acme Audio", "+14155550142", "acmeaudio.com"]);
  // Anyone can send the public form with someone else's email. It must not cost us the way to reach them.
  assert.equal((await form(email)).status, 200);
  saved = await row(email);
  assert.deepEqual([saved.company, saved.contactApp, saved.contactHandle, saved.website], ["Acme Form", "WhatsApp", "+14155550142", "acmeaudio.com"]);
  // A form without the question, or from an unknown place, keeps both. An empty answer to the question clears it.
  assert.deepEqual([saved.region, saved.targetMarkets], ["BR", ["DE", "FR"]]);
  assert.equal((await form(email, { targetMarkets: [] }, "PT")).status, 200);
  saved = await row(email);
  assert.deepEqual([saved.region, saved.targetMarkets], ["PT", []]);

  for (const expired of [{ status: "pending", createdAt: new Date(Date.now() - 91 * DAY) }, { status: "declined", reviewedAt: new Date(Date.now() - 91 * DAY) }, { status: "approved", reviewedAt: new Date(Date.now() - 366 * DAY) }] as const) {
    await change(email, { ...expired, region: "BR", targetMarkets: ["DE"] });
    assert.equal(await state(await get(email)), null);
    assert.equal((await form(email)).status, 200);
    saved = await row(email);
    assert.deepEqual([saved.status, saved.reviewedAt, saved.contactApp, saved.contactHandle, saved.website], ["pending", null, null, null, null]);
    assert.deepEqual([saved.region, saved.targetMarkets], [null, []]);
    await change(email, { ...expired, region: "BR", targetMarkets: ["DE"] });
    assert.deepEqual(await state(await post(answers(email))), { status: "pending", claimed: false, contactApp: "WhatsApp" });
    saved = await row(email);
    assert.deepEqual([saved.role, saved.companySize, saved.chatApps, saved.tools, saved.region, saved.targetMarkets], ["", "", [], [], null, []]);
  }
});
