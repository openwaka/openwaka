import { db, requireRow, tables } from "@waka/db";
import { eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { globSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { after, describe, it, type TestContext } from "node:test";

import { slackRoomFixture } from "../agent/lib/slack-room-fixture";
import { resultSummary } from "../agent/lib/web-scheduled";
import { captureProductEvents, ownProperties } from "./analytics/capture-fixture";
import type { EmailMessage } from "./email";
import { driveAction } from "./google-comment-reply";
import { remindUnpaidRenewals } from "./billing/grace-reminders";
import { docReaderPath } from "./doc-path";
import { goalLinkPath } from "./goals";
import { LOCALES } from "./locale";
import { noticeEmail, notifyConnectorExpired, notifyTeamAdmins, sendNotice, type Notice } from "./notification-emails";

const ORG = "org-1";
const NOTICES: Notice[] = [
  { kind: "welcome" },
  { kind: "email_confirmation", organizationId: ORG },
  { kind: "goal_shared", owner: "Bo <b>", title: "Stock <check>", path: goalLinkPath(ORG, "g1") },
  { kind: "goal_shared", offer: true, owner: "Bo <b>", title: "Stock <check>", path: goalLinkPath(ORG, "g1") },
  { kind: "account_deleted" },
  { kind: "team_deleted", team: "Tea <Co>", byYou: true },
  { kind: "team_deleted", team: "Tea <Co>", byYou: false },
  { kind: "removed_from_team", team: "Tea <Co>" },
  { kind: "role_changed", organizationId: ORG, team: "Tea <Co>", role: "admin" },
  { kind: "role_changed", organizationId: ORG, team: "Tea <Co>", role: "member" },
  { kind: "invite_accepted", organizationId: ORG, team: "Tea <Co>", member: "Bo <b>" },
  { kind: "joined_by_link", organizationId: ORG, team: "Tea <Co>", member: "Bo <b>" },
  { kind: "grace_ending", organizationId: ORG, team: "Tea <Co>", deadline: new Date("2026-12-20T09:30:00Z") },
  { kind: "subscription_ended", organizationId: ORG, team: "Tea <Co>" },
  { kind: "credits_added", organizationId: ORG, team: "Tea <Co>", credits: "4,000", source: "plan" },
  { kind: "credits_added", organizationId: ORG, team: "Tea <Co>", credits: "4,000", source: "top_up" },
  ...(["waiting", "paused", "finished"] as const).map(state => ({ kind: "goal" as const, state, title: "Stock <check>", path: goalLinkPath(ORG, "g1") })),
  { kind: "task_failed", organizationId: ORG, task: "Stock <check>", detail: "The task could not run.", path: "/reminders/t1?tab=runs&run=r1" },
  { kind: "task_summary", organizationId: ORG, subject: "Weekly summary <Co>", paragraphs: ["Stock <check> ran 7 times."], path: "/reminders" },
  { kind: "task_auto_paused", organizationId: ORG, task: "Stock <check>", detail: "Paused after repeated failures.", path: "/reminders/t1" },
  { kind: "task_creator_left", count: 1, organizationId: ORG, team: "Tea <Co>", task: "Stock <check>", detail: "Paused because its creator left.", path: "/reminders" },
  { kind: "task_creator_left", count: 3, organizationId: ORG, team: "Tea <Co>", task: "Stock <check>", detail: "Paused because its creator left.", path: "/reminders" },
  { kind: "doc_requested", organizationId: ORG, team: "Tea <Co>", member: "Ana <x>", title: "Stock <check>", created: true },
  { kind: "doc_requested", organizationId: ORG, team: "Tea <Co>", member: "Ana <x>", title: "Stock <check>", created: false },
  { kind: "doc_shared", title: "Stock <check>", path: docReaderPath("d1") },
  { kind: "plugin_requested", organizationId: ORG, team: "Tea <Co>", member: "Ana <x>", plugin: "Stock <check>", path: "/connector?q=Stock%20%3Ccheck%3E" },
  { kind: "skill_submitted", organizationId: ORG, team: "Tea <Co>", member: "Ana <x>", skill: "weekly-report", path: "/skills/weekly-report?submission=s1" },
  { kind: "skill_decided", organizationId: ORG, team: "Tea <Co>", admin: "Bob <x>", skill: "weekly-report", returnReason: null },
  { kind: "skill_decided", organizationId: ORG, team: "Tea <Co>", admin: "Bob <x>", skill: "weekly-report", returnReason: null, off: true },
  { kind: "skill_decided", organizationId: ORG, team: "Tea <Co>", admin: "Bob <x>", skill: "weekly-report", returnReason: "Add <an> example" },
  { kind: "connector_expired", organizationId: ORG, team: "Tea <Co>", provider: "gmail", service: "Gmail", account: "Work <inbox>" },
  { kind: "mcp_sign_in_lost", organizationId: ORG, team: "Tea <Co>", server: "Orders <x>", path: "/connector/mcp/s1" },
];

describe("notice emails", () => {
  it("builds every notice in every language with escaped HTML and a localized footer", () => {
    for (const locale of LOCALES) {
      for (const notice of NOTICES) {
        const message = noticeEmail("a@example.org", locale, notice, "https://waka.example");
        assert.ok(message.subject.trim(), `${locale} ${notice.kind} subject`);
        assert.ok(message.text.trim(), `${locale} ${notice.kind} text`);
        assert.doesNotMatch(message.html, /<Co>|<b>|<x>|<check>|<inbox>/, `${locale} ${notice.kind} escapes`);
        if (locale === "en") assert.doesNotMatch(`${message.subject}${message.text}${message.html}`, /[一-鿿]/);
        if (locale !== "en") assert.doesNotMatch(`${message.subject}${message.text}${message.html}`, /You received|your AI coworker/);
      }
    }
  });

  it("links buttons to the deployment and leaves them out without an origin", () => {
    const linked = noticeEmail("a@example.org", "en", { kind: "subscription_ended", organizationId: ORG, team: "Tea" }, "https://waka.example/");
    assert.match(linked.html, /href="https:\/\/waka\.example\/billing\?org=org-1"/);
    assert.match(linked.text, /Choose a plan: https:\/\/waka\.example\/billing\?org=org-1/);
    const bare = noticeEmail("a@example.org", "en", { kind: "subscription_ended", organizationId: ORG, team: "Tea" }, null);
    assert.doesNotMatch(bare.html, /href=/);
    assert.doesNotMatch(bare.text, /https?:/);
  });

  it("opens a page of the console in every language, with the team it is about", () => {
    const routes = ["(app)/(workbench)", "(docs)"].flatMap((group) => globSync("**/page.tsx", { cwd: fileURLToPath(new URL(`../app/${group}`, import.meta.url)) }))
      .map((file) => new RegExp(`^/${file.replace(/\/?page\.tsx$/, "").replace(/\[[^\]]+\]/g, "[^/]+")}$`));
    for (const locale of LOCALES) {
      for (const notice of NOTICES) {
        const link = noticeEmail("a@example.org", locale, notice, "https://waka.example").text.match(/https:\/\/waka\.example\S+/)?.[0];
        if (!link) {
          assert.match(notice.kind, /_deleted$|^removed_from_team$/);
          continue;
        }
        const url = new URL(link);
        assert.ok(routes.some((route) => route.test(url.pathname)), `${locale} ${notice.kind} ${url.pathname}`);
        // A welcome comes before the first team, and the Doc reader does not depend on the open team.
        assert.equal(url.searchParams.get("org"), ["welcome", "doc_shared"].includes(notice.kind) ? null : ORG, `${locale} ${notice.kind}`);
        if (notice.kind === "connector_expired") assert.equal(url.pathname, "/connector/gmail", locale);
      }
    }
  });

  it("shows the grace deadline in UTC in the reader's language", () => {
    const deadline = new Date("2026-12-20T09:30:00Z");
    assert.match(noticeEmail("a@x.org", "en", { kind: "grace_ending", organizationId: ORG, team: "T", deadline }, null).text, /December 20, 2026.*9:30.*UTC/);
    assert.match(noticeEmail("a@x.org", "zh", { kind: "grace_ending", organizationId: ORG, team: "T", deadline }, null).text, /2026年12月20日/);
  });

  it("sends in each recipient's language, skips placeholders and survives failures", async (t) => {
    t.mock.method(console, "warn", () => {});
    const sent: EmailMessage[] = [];
    let fail = true;
    await sendNotice([
      { email: "first@example.org", locale: "zh" },
      { email: "123@whatsapp.invalid", locale: "en" },
      { email: "second@example.org", locale: "de" },
    ], { kind: "welcome" }, async (message) => {
      if (fail) { fail = false; throw new Error("boom"); }
      sent.push(message);
    });
    assert.deepEqual(sent.map((m) => [m.to, m.subject]), [["second@example.org", "Willkommen bei Setall"]]);
    await sendNotice({ email: "a@example.org" }, { kind: "welcome" }, null);
  });

  it("tells expired hidden chat-app connections that they cannot be signed in to again", () => {
    const notice: Notice = { kind: "connector_expired", organizationId: ORG, team: "Tea Co", provider: "slack", service: "Slack", account: "Legacy Slack" };
    const zh = noticeEmail("a@example.org", "zh", notice, "https://waka.example");
    assert.match(zh.text, /此连接已失效，无法重新登录/);
    assert.doesNotMatch(zh.subject + zh.text, /重新连接/);
    const en = noticeEmail("a@example.org", "en", notice, "https://waka.example");
    assert.match(en.text, /expired and cannot be signed in to again/);
    assert.doesNotMatch(en.subject + en.text, /\bReconnect\b/);
    for (const locale of ["pt-BR", "de"] as const) {
      const msg = noticeEmail("a@example.org", locale, notice, "https://waka.example");
      assert.ok(msg.subject.trim() && msg.text.trim());
    }
  });
});

describe("result summary", () => {
  it("removes Markdown marks and cuts long results at a word", () => {
    assert.equal(resultSummary("## Low stock\n\n- **Canvas** 38: 4 left\n- [Loafer](https://x.example) 40: `2` left"), "Low stock\n\nCanvas 38: 4 left\nLoafer 40: 2 left");
    assert.equal(resultSummary("*Done*: see _notes_ in sales_report_final.csv, 3 * 4 * 5"), "Done: see notes in sales_report_final.csv, 3 * 4 * 5");
    assert.equal(resultSummary("```\nonly code\n```"), "");
    assert.doesNotMatch(resultSummary(`${"x".repeat(399)}😀 tail`), /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    const long = resultSummary(`${"word ".repeat(200)}end`);
    assert.ok(long.length <= 401);
    assert.match(long, /word…$/);
  });
});

describe("notice recipients", () => {
  it("tells a private account's owner, and a team's verified admins for a team account or a new member", async (t) => {
    t.mock.property(process, "env", { ...process.env, RESEND_API_KEY: "re_test", RESEND_EMAIL_DOMAIN: "example.test", BETTER_AUTH_URL: "https://waka.example" });
    const sent: string[] = [];
    const links: string[] = [];
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      sent.push(`${body.subject} -> ${body.to[0]}`);
      links.push(body.text.match(/https:\S+/)[0]);
      return Response.json({ id: "email" });
    });
    const organizationId = randomUUID();
    await db.insert(tables.organization).values({ id: organizationId, name: "Tea", slug: organizationId });
    const people: Record<string, { userId: string; memberId: string; email: string }> = {};
    for (const [name, role, emailVerified] of [["admin", "admin", true], ["unverified", "admin", false], ["owner", "member", true]] as const) {
      const person = { userId: randomUUID(), memberId: randomUUID(), email: `${name}-${randomUUID()}@example.org` };
      people[name] = person;
      await db.insert(tables.user).values({ id: person.userId, name, email: person.email, emailVerified, locale: "en" });
      await db.insert(tables.member).values({ id: person.memberId, organizationId, userId: person.userId, role });
    }
    t.after(async () => {
      await db.delete(tables.organization).where(inArray(tables.organization.id, [organizationId]));
      await db.delete(tables.user).where(inArray(tables.user.id, Object.values(people).map(({ userId }) => userId)));
    });
    const connect = async (ownerMemberId: string | null) => requireRow((await db.insert(tables.connection).values({
      organizationId, provider: "gmail", accountLabel: ownerMemberId ? "Work" : "Team", status: "expired", connectedByUserId: people.owner!.userId,
      connectedAccountId: randomUUID(), remoteProjectId: "p", providerConfigId: "c", remoteUserId: organizationId, ownerMemberId,
    }).returning())[0]).id;
    await notifyConnectorExpired(await connect(people.owner!.memberId));
    await notifyConnectorExpired(await connect(null));
    await notifyTeamAdmins(organizationId, (team) => ({ kind: "joined_by_link", organizationId, team, member: "Bo" }));
    assert.deepEqual(sent, [
      `Reconnect Gmail in Setall -> ${people.owner!.email}`,
      `Reconnect Gmail in Setall -> ${people.admin!.email}`,
      `Bo joined Tea -> ${people.admin!.email}`,
    ]);
    assert.deepEqual(links, ["/connector/gmail", "/connector/gmail", "/members"].map(path => `https://waka.example${path}?org=${organizationId}`));
  });
});

describe("expired account notices", () => {
  const CONNECTOR = "https://connector.example.test";

  /** A team in Slack with two admins, an unverified admin, an account owner and a teammate. Records every DM and email. */
  async function setup(t: TestContext) {
    t.mock.property(process, "env", {
      ...process.env, RESEND_API_KEY: "re_test", RESEND_EMAIL_DOMAIN: "example.test", BETTER_AUTH_URL: "https://waka.example", WAKA_APP_URL: "",
      OOMOL_PROJECT_API_KEY: "project", OOMOL_PROJECT_ID: "p", OOMOL_PERSONAL_API_KEY: "team", OOMOL_CONNECTOR_BASE_URL: CONNECTOR,
    });
    t.mock.method(console, "warn", () => {});
    const organizationId = randomUUID();
    await db.insert(tables.organization).values({ id: organizationId, name: "Tea", slug: organizationId });
    const people = {} as Record<"ada" | "bob" | "unverified" | "owner" | "mate", { userId: string; memberId: string; email: string }>;
    for (const [name, role, emailVerified] of [["ada", "admin", true], ["bob", "admin", true], ["unverified", "admin", false], ["owner", "member", true], ["mate", "member", true]] as const) {
      const person = { userId: randomUUID(), memberId: randomUUID(), email: `${name}-${randomUUID()}@example.org` };
      people[name] = person;
      await db.insert(tables.user).values({ id: person.userId, name, email: person.email, emailVerified, locale: "en" });
      await db.insert(tables.member).values({ id: person.memberId, organizationId, userId: person.userId, role });
    }
    t.after(async () => {
      await db.delete(tables.organization).where(eq(tables.organization.id, organizationId));
      await db.delete(tables.user).where(inArray(tables.user.id, Object.values(people).map(({ userId }) => userId)));
    });
    /** Slack user IDs by person. Remove one to take them out of the workspace. */
    const profiles: Record<string, string> = Object.fromEntries(Object.entries(people).map(([name, { email }]) => ["U" + name.toUpperCase(), email]));
    const { team } = await slackRoomFixture(t, organizationId, profiles);
    const dms: { channel: string; text: string }[] = [], emails: string[] = [];
    const slack = { post: () => Response.json({ ok: true, ts: "1.1", message: {} }) };
    const fetch = globalThis.fetch;
    t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.origin === CONNECTOR) return Response.json({ success: false, errorCode: "credential_expired", message: "token sk-123 was revoked" }, { status: 401 });
      if (url.hostname === "api.resend.com") {
        emails.push(JSON.parse(String(init?.body)).to[0]);
        return Response.json({ id: "email" });
      }
      const operation = url.pathname.split("/").at(-1);
      if (url.hostname !== "slack.com" || (operation !== "conversations.open" && operation !== "chat.postMessage")) return fetch(input, init);
      const raw = String(init?.body);
      const body = new URLSearchParams(raw.startsWith("{") ? JSON.parse(raw) : raw);
      if (operation === "conversations.open") return Response.json({ ok: true, channel: { id: "D" + body.get("users") } });
      dms.push({ channel: body.get("channel")!, text: body.get("markdown_text")! });
      return slack.post();
    });
    const connect = async (ownerMemberId: string | null, status: "active" | "expired" = "expired", accountLabel = ownerMemberId ? "Work" : "Company") =>
      requireRow((await db.insert(tables.connection).values({
        organizationId, provider: "googledrive", accountLabel, status, connectedByUserId: people.owner.userId, connectedAccountId: randomUUID(),
        remoteProjectId: "p", providerConfigId: "c", remoteUserId: organizationId, ownerMemberId,
      }).returning())[0]);
    return { organizationId, team, people, profiles, dms, emails, slack, connect, channels: () => dms.map(({ channel }) => channel).sort() };
  }

  it("sends a private or shared account's notice to its owner's DM only", async (t) => {
    const { organizationId, people, dms, emails, connect } = await setup(t);
    const { id } = await connect(people.owner.memberId);
    await notifyConnectorExpired(id);
    assert.deepEqual(dms, [{ channel: "DUOWNER", text: [
      "**Reconnect Googledrive in Setall**",
      "The sign-in for Googledrive (Work) in Tea expired, so Setall cannot use it until it is reconnected. Automations that need it will fail until then. Ones started by its events stay paused until someone resumes them.",
      `[Reconnect](https://waka.example/connector/googledrive?org=${organizationId})`,
    ].join("\n\n") }]);
    await db.insert(tables.connectionMemberAccess).values({ connectionId: id, organizationId, memberId: people.mate.memberId });
    await notifyConnectorExpired(id);
    assert.deepEqual(dms.map(({ channel }) => channel), ["DUOWNER", "DUOWNER"]);
    assert.deepEqual(emails, []);
  });

  it("sends a team account's notice to the admins the email goes to, in each one's language", async (t) => {
    const { people, dms, emails, connect, channels } = await setup(t);
    await db.update(tables.user).set({ locale: "zh" }).where(eq(tables.user.id, people.bob.userId));
    await notifyConnectorExpired((await connect(null)).id);
    assert.deepEqual(channels(), ["DUADA", "DUBOB"]);
    assert.match(dms.find(({ channel }) => channel === "DUBOB")!.text, /\[重新连接\]\(https:\/\/waka\.example\/connector\/googledrive\?org=[\w-]+\)$/);
    assert.deepEqual(emails, []);
  });

  it("keeps names from adding links, mentions or formatting", async (t) => {
    const { people, dms, connect } = await setup(t);
    await notifyConnectorExpired((await connect(people.owner.memberId, "expired", "<!channel> [x](//evil) *b*")).id);
    assert.ok(dms[0]!.text.includes("(\\<!channel\\> \\[x\\](//evil) \\*b\\*)"), dms[0]!.text);
  });

  it("emails only the people Slack cannot find", async (t) => {
    const { people, profiles, emails, connect, channels } = await setup(t);
    const events = captureProductEvents(t);
    delete profiles.UBOB;
    delete profiles.UOWNER;
    await notifyConnectorExpired((await connect(null)).id);
    assert.deepEqual([channels(), emails], [["DUADA"], [people.bob.email]]);
    const event = await events.next();
    assert.equal(event.event, "waka_connection_expired_dm_finished");
    assert.deepEqual([ownProperties(event).scope, ownProperties(event).outcome], ["team", "partial"]);
    assert.doesNotMatch(JSON.stringify(event), /Company|Tea|example\.org/);
    await notifyConnectorExpired((await connect(people.owner.memberId)).id);
    assert.deepEqual([channels(), emails], [["DUADA"], [people.bob.email, people.owner.email]]);
    assert.equal(ownProperties(await events.next()).outcome, "none");
  });

  it("emails when Slack refuses or drops the message, and when the team has no Slack", async (t) => {
    const { organizationId, people, dms, emails, slack, connect } = await setup(t);
    const { id } = await connect(people.owner.memberId);
    for (const post of [() => Response.json({ ok: false, error: "messages_tab_disabled" }), () => { throw new TypeError("fetch failed"); }]) {
      slack.post = post;
      await notifyConnectorExpired(id);
    }
    assert.deepEqual([dms.length, emails], [2, [people.owner.email, people.owner.email]]);
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, organizationId));
    await notifyConnectorExpired(id);
    assert.deepEqual([dms.length, emails.length], [2, 3]);
  });

  it("tells people once per failure, however many calls hit it, and again after a reconnect fails later", async (t) => {
    const { people, dms, emails, slack, connect } = await setup(t);
    const account = await connect(people.owner.memberId, "active");
    const use = (row: typeof account) => Promise.allSettled(Array.from({ length: 5 }, () => driveAction(row, "files.get", {})));
    await use(account);
    await use(account);
    assert.deepEqual([dms.length, emails], [1, []]);
    assert.doesNotMatch(dms[0]!.text, /sk-123|revoked/);
    // Signed in again, then expired again, now with Slack down.
    slack.post = () => Response.json({ ok: false, error: "fatal_error" });
    const again = requireRow((await db.update(tables.connection).set({ status: "active", connectedAccountId: randomUUID() }).where(eq(tables.connection.id, account.id)).returning())[0]);
    await use(again);
    await use(again);
    assert.deepEqual([dms.length, emails], [2, [people.owner.email]]);
  });
});

describe("unpaid renewal reminders", () => {
  const orgs: string[] = [];
  const users: string[] = [];
  after(async () => {
    if (orgs.length) await db.delete(tables.organization).where(inArray(tables.organization.id, orgs));
    if (users.length) await db.delete(tables.user).where(inArray(tables.user.id, users));
  });

  it("emails admins once, only for grace credits that end 24 to 48 hours after the run", async (t) => {
    t.mock.property(process, "env", {
      ...process.env, WAKA_BILLING: "1", RESEND_API_KEY: "re_test", RESEND_EMAIL_DOMAIN: "example.test", BETTER_AUTH_URL: "https://waka.example",
    });
    const now = new Date("2026-12-16T09:00:00Z");
    const make = async (name: string, hours: number | null, grace = true) => {
      const org = requireRow((await db.insert(tables.organization).values({
        id: randomUUID(), name, slug: `t-${randomUUID()}`, createdAt: now,
      }).returning())[0]);
      orgs.push(org.id);
      const user = requireRow((await db.insert(tables.user).values({
        id: randomUUID(), name: "Admin", email: `${randomUUID()}@example.org`, emailVerified: true, locale: "en", createdAt: now, updatedAt: now,
      }).returning())[0]);
      users.push(user.id);
      await db.insert(tables.member).values({ id: randomUUID(), organizationId: org.id, userId: user.id, role: "admin", createdAt: now });
      if (hours !== null) {
        await db.insert(tables.creditGrant).values({
          organizationId: org.id, source: "subscription", stripeInvoiceId: `in_${randomUUID()}`, amountMicros: BigInt(1_000_000),
          remainingMicros: BigInt(1_000_000), unpaidGrace: grace, expiresAt: new Date(now.getTime() + hours * 3_600_000), createdAt: now,
        });
      }
      return user.email;
    };
    const due = await make("Due team", 30);
    await make("Too early", 60);
    await make("Too late", 10);
    await make("Paid", 30, false);
    const subjects: Array<[string, string]> = [];
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      subjects.push([body.to[0], body.subject]);
      return Response.json({ id: "email" });
    });
    assert.equal(await remindUnpaidRenewals(now), 1);
    assert.deepEqual(subjects, [[due, "Your Setall plan payment is still due"]]);
    // A run that starts a few minutes late covers the same window, so the next day's run does not repeat it.
    subjects.length = 0;
    await make("On the edge", 48.05);
    assert.equal(await remindUnpaidRenewals(new Date("2026-12-16T09:05:00Z")), 1);
    assert.deepEqual(subjects, [[due, "Your Setall plan payment is still due"]]);
  });
});
