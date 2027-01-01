// One team per deployment (LICENSE condition 1a). Without WAKA_MULTI_TEAM=1 the first account creates the team and
// everyone else joins it by invitation or join link. The shared stack hosts many teams, so this spec starts its own web
// on an empty database with WAKA_MULTI_TEAM unset.
import pg from "pg";

import { createMigratedDatabase, dropDatabase } from "../../local-db.mjs";
import { test } from "../harness.mjs";

test("one team: the first account creates the team, a later sign-up asks for an invitation and joins by link", async (t) => {
  const url = new URL(t.stack.databaseUrl);
  url.pathname = `/${t.stack.database}_one_team`;
  const databaseUrl = url.toString();
  await createMigratedDatabase(databaseUrl);
  const db = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  let web;
  try {
    web = await t.stack.startWeb("one-team", { DATABASE_URL: databaseUrl, DATABASE_URL_UNPOOLED: databaseUrl, WAKA_MULTI_TEAM: "" });
    const teams = async () => (await db.query("select id, name from organization")).rows;
    async function signIn(page, email) {
      await page.goto(`${web.url}/login`);
      const after = t.mailCursor();
      await page.getByLabel("Work email").fill(email);
      await page.getByRole("button", { name: "Continue with email", exact: true }).click();
      await page.getByLabel("Code").fill(await t.latestSignInCode(email, { after }));
      await page.waitForURL((next) => !next.pathname.startsWith("/login"), { timeout: 90_000 });
    }

    // The first account on an empty deployment names and creates the team.
    const admin = await t.page(null);
    await signIn(admin, `${t.uid("e2e-")}@example.test`);
    await t.createTeamInBrowser(admin, "Only Team");
    const [team, ...others] = await teams();
    t.assert.equal(team?.name, "Only Team");
    t.assert.deepEqual(others, []);

    // The team menu no longer offers Create team.
    await admin.getByRole("button", { name: "Switch team" }).click({ timeout: 60_000 });
    await admin.getByText("Manage account and teams").waitFor({ timeout: 30_000 });
    t.assert.equal(await admin.getByText("Create team", { exact: true }).count(), 0);
    // This web shares no agent with its database, so capture the menu alone rather than the chat behind it.
    await t.screenshot(admin, "团队菜单-单团队部署里没有「Create team」", { locator: admin.getByRole("menu") });
    await admin.keyboard.press("Escape");

    // A later sign-up gets no team of its own and is asked for an invitation.
    const visitorEmail = `${t.uid("e2e-")}@example.test`;
    const visitor = await t.page(null);
    await signIn(visitor, visitorEmail);
    await visitor.waitForURL((next) => next.pathname === "/onboarding/org", { timeout: 90_000 });
    await visitor.getByRole("heading", { name: "Ask for an invitation" }).waitFor({ timeout: 60_000 });
    await visitor.getByText("This deployment hosts one team. Ask its admin for an invitation link.").waitFor();
    t.assert.equal(await visitor.getByLabel("Team name").count(), 0);
    await t.screenshot(visitor, "新注册的人-没有自己的团队，提示找管理员要邀请链接");
    t.assert.equal((await teams()).length, 1);

    // The server refuses a second team even when asked directly.
    const refused = await visitor.evaluate(async () => {
      const response = await fetch("/api/auth/organization/create", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Second", slug: `second-${Date.now()}` }),
      });
      return { status: response.status, body: await response.json() };
    });
    t.assert.equal(refused.status, 403);
    t.assert.equal(refused.body.code, "TEAM_LIMIT_REACHED");
    t.assert.equal((await teams()).length, 1);

    // The admin's join link still brings the new account into the one team.
    const { token } = await admin.evaluate(async (orgId) => {
      const response = await fetch(`/api/orgs/${orgId}/invite-link`, { method: "POST" });
      return response.json();
    }, team.id);
    await visitor.goto(`${web.url}/join/${token}`);
    await visitor.getByRole("button", { name: "Join team" }).click({ timeout: 60_000 });
    await visitor.waitForURL((next) => next.pathname === "/chat", { timeout: 90_000 });
    await visitor.getByText("You joined Only Team.").waitFor({ timeout: 30_000 });
    await admin.goto(`${web.url}/members`);
    await admin.getByRole("row").filter({ hasText: visitorEmail }).waitFor({ timeout: 60_000 });
    await t.screenshot(admin, "成员页-新账号用加入链接进了这个唯一的团队");
    const rows = (await db.query(
      `select m.role, m."organizationId" from member m join "user" u on u.id = m."userId" where u.email = $1`,
      [visitorEmail],
    )).rows;
    t.assert.deepEqual(rows, [{ role: "member", organizationId: team.id }]);
    t.assert.equal((await teams()).length, 1);
    t.assert.deepEqual([...admin.errors, ...visitor.errors], []);
  } finally {
    await web?.stop();
    await db.end();
    await dropDatabase(databaseUrl);
  }
}, { timeout: 480_000 });

test("hosted teams: billing unlocks the starter offer in stages on the first team and shows zero on the second", async (t) => {
  const user = await t.user("Team creator");
  const first = await t.team(user, "First team");
  const page = await t.page(user);
  await page.goto("/billing");
  const plan = page.getByRole("region", { name: "Plan", exact: true });
  const credits = page.getByRole("region", { name: "Credits", exact: true });
  await plan.getByText(/Free gives up to 10,000 credits/).waitFor({ timeout: 60_000 });
  // At the default price: US$2.50 now, US$10 with Slack, US$2.50 with a chat app and US$10 with a teammate or a plan.
  await credits.getByText("1,000", { exact: true }).first().waitFor();
  const unlocks = credits.getByRole("list");
  t.assert.deepEqual(await unlocks.getByRole("link").allInnerTexts(), [
    "Connect Slack or Microsoft Teams where available\n+4,000", "Link a chat app\n+1,000", "Verify two members’ emails or start Team\n+4,000",
  ]);
  t.assert.equal(await unlocks.getByRole("link", { name: /Connect Slack or Microsoft Teams where available/ }).getAttribute("href"), "/channels");
  t.assert.equal(await unlocks.getByRole("link", { name: /Link a chat app/ }).getAttribute("href"), "/channels");
  await t.screenshot(page, "first-team-starter", { caption: "A new first team starts with 1,000 free credits and sees what unlocks the rest of the 10,000." });

  const teammate = await t.member(user, first, "First teammate");
  await t.query('UPDATE "user" SET "emailVerified" = true WHERE id IN ($1, $2)', [user.userId, teammate.userId]);
  await page.reload();
  await credits.getByText("5,000", { exact: true }).first().waitFor();
  t.assert.deepEqual(await credits.getByRole("list").getByRole("link").allInnerTexts(), ["Connect Slack or Microsoft Teams where available\n+4,000", "Link a chat app\n+1,000"]);
  const grants = await t.query('SELECT source, "amountMicros" FROM credit_grant WHERE "organizationId" = $1 ORDER BY source', [first.id]);
  t.assert.deepEqual(grants.map((grant) => [grant.source, grant.amountMicros]), [["starter", "2500000"], ["starter_team", "10000000"]]);
  await t.screenshot(page, "first-team-teammate", { caption: "A second verified member unlocks 4,000 more credits. The shared workspace reward and personal chat app reward remain." });

  await t.query('INSERT INTO teams_connection (id, "organizationId", "teamsTenantId") VALUES ($1,$2,$3)',
    [t.uid("install-"), first.id, t.uid("tenant-")]);
  await page.reload();
  await credits.getByText("9,000", { exact: true }).first().waitFor();
  t.assert.deepEqual(await credits.getByRole("list").getByRole("link").allInnerTexts(), ["Link a chat app\n+1,000"]);
  await t.screenshot(page, "teams-linked", { caption: "Linking Teams unlocks the shared 4,000-credit workspace reward." });

  const person = t.uid("person-");
  await t.query('INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1,$2,$3,false,now(),now())',
    [person, "Teams colleague", person + "@teams.invalid"]);
  await t.query('INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES ($1,$2,$3,$4,now())',
    [t.uid("member-"), first.id, person, "member"]);
  const members = await t.page(user);
  await members.goto("/members");
  await members.getByText("Teams colleague", { exact: true }).filter({ visible: true }).waitFor();
  await members.getByText("Teams", { exact: true }).filter({ visible: true }).waitFor();
  t.assert.doesNotMatch(await members.locator("body").innerText(), /@teams\.invalid/);
  await t.screenshot(members, "teams-member", { caption: "The member list shows the channel instead of an internal address." });

  const noCredits = page.getByText(/This team starts without free credits/);
  await page.goto("/onboarding/org");
  await noCredits.waitFor();
  await t.screenshot(page, "second-team-notice", { caption: "Before creating a second team, the form says that it starts without free credits." });

  const second = await t.team(user, "Second team");
  await page.goto("/billing");
  await credits.getByText("0", { exact: true }).waitFor();
  await plan.getByText("Free", { exact: true }).waitFor();
  t.assert.equal(await plan.getByText(/Free gives/).count(), 0);
  t.assert.doesNotMatch(await credits.innerText(), /NaN|Infinity/);
  await t.screenshot(page, "second-team-credits", { caption: "The next team starts with zero credits and can select a paid plan." });

  // Waka still introduces itself there, without the model, and says where to get credits. A reload shows it once.
  await page.goto("/chat");
  const replies = page.locator(".is-assistant");
  await replies.filter({ hasText: "Hi Team creator, I'm Setall" }).filter({ hasText: "Your team has no credits right now" }).waitFor({ timeout: 90_000 });
  t.assert.equal(await replies.getByRole("link", { name: "Get credits in Billing" }).getAttribute("href"), "/billing");
  await page.reload();
  await replies.filter({ hasText: "Your team has no credits right now" }).waitFor({ timeout: 60_000 });
  t.assert.equal(await replies.count(), 1);
  t.assert.doesNotMatch(await replies.innerText(), /out of credits/);
  await t.screenshot(page, "second-team-welcome", { caption: "A team without credits gets a normal welcome with a link to Billing." });
  // A real request still gets the short notice.
  await page.getByRole("textbox", { name: "Message Setall" }).fill("Research our competitors");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await replies.filter({ hasText: "Your team is out of credits. Go to Billing." }).waitFor({ timeout: 60_000 });
  t.assert.deepEqual(await t.query('SELECT 1 FROM credit_grant WHERE "organizationId" = $1', [second.id]), []);

  await page.goto("/orgs");
  const createLink = page.getByRole("link", { name: "Create a team", exact: true });
  await createLink.waitFor();
  await t.team(user, "Third team");
  await page.goto("/orgs");
  await page.getByText("Third team", { exact: true }).first().waitFor();
  t.assert.equal(await createLink.count(), 0);
  t.assert.deepEqual(page.errors, []);
}, { billing: true, stripe: true, timeout: 150_000 });
