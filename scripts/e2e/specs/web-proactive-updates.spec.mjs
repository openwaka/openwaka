import { randomUUID } from "node:crypto";
import { copyFile, mkdir } from "node:fs/promises";
import { test } from "../harness.mjs";

const SHOTS = "/tmp/proactive-screenshots";
const PHONE = { width: 375, height: 812 };

async function shot(t, page, name, caption) {
  await mkdir(SHOTS, { recursive: true });
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await copyFile(await t.screenshot(page, name, { caption }), SHOTS + "/" + name + ".png");
}

async function joinAsMember(t, admin, team) {
  const { token } = await t.api(admin, `/api/orgs/${team.id}/invite-link`, { method: "POST" });
  const member = await t.user("Casey");
  await t.api(member, "/api/join/" + token, { method: "POST" });
  await t.api(member, "/api/auth/organization/set-active", { method: "POST", body: { organizationId: team.id } });
  return member;
}

const fits = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

test("admins turn on, pause and resume system routines, members only read them", async t => {
  const admin = await t.user("Robin"), team = await t.team(admin, "Paper Kite"), member = await joinAsMember(t, admin, team);
  const open = async (page, scope = "Filter by trigger", option = "System routines") => {
    await page.goto("/reminders");
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    await page.getByRole("combobox", { name: scope, exact: true }).click();
    await page.getByRole("option", { name: option }).click();
    await page.keyboard.press("Escape");
    const list = page.getByRole("list", { name: option });
    await list.waitFor();
    return list;
  };
  const page = await t.page(admin);
  let list = await open(page);
  t.assert.equal(await list.getByRole("listitem").count(), 2);
  t.assert.equal(await list.getByText("An admin can turn it on.").count(), 1);
  t.assert.equal(await page.getByRole("button", { name: "New automation" }).count(), 0, "nothing to create here");

  await t.query('UPDATE organization SET "timeZone"=$2 WHERE id=$1', [team.id, "Europe/Berlin"]);
  await t.query(`INSERT INTO slack_connection(id,"organizationId","slackTeamId","slackTeamName","appId","botUserId","botTokenSealed","updatedAt")
    VALUES ($1,$2,$1,'Paper Kite','A','U','unused',now())`, [randomUUID(), team.id]);
  list = await open(page);
  t.assert.equal(await list.getByText(/^Next check /).count(), 1, "Heartbeat is on once Slack is connected");
  t.assert.equal(await list.getByText("Off", { exact: true }).count(), 1);
  await shot(t, page, "system-routines-default", "Heartbeat is on by default. Workflow Discovery is off until an admin turns it on.");
  await list.getByRole("button", { name: "Turn on Workflow Discovery" }).click();
  await page.getByText("System routine turned on", { exact: true }).waitFor();
  t.assert.equal(await list.getByText(/^Next check /).count(), 2);
  await shot(t, page, "system-routines", "System routines show what Waka checks, when it checks next, and Pause.");
  await list.getByRole("button", { name: "Pause Heartbeat" }).click();
  await page.getByText("System routine paused", { exact: true }).waitFor();
  await list.getByText("Paused by an admin").waitFor();
  t.assert.deepEqual(await t.query('SELECT kind,status,"pauseReason","pausedByUserId" FROM proactive_routine_state WHERE "organizationId"=$1 AND status=$2', [team.id, "paused"]),
    [{ kind: "heartbeat", status: "paused", pauseReason: "manual", pausedByUserId: admin.userId }]);

  const phone = await t.page(member, { viewport: PHONE });
  const readOnly = await open(phone);
  await readOnly.getByText("Paused by an admin").waitFor();
  t.assert.equal(await readOnly.getByRole("button").count(), 0, "a member has no controls");
  t.assert.ok(await fits(phone));
  await shot(t, phone, "system-routines-mobile", "A member reads the same list on a 375 px screen, without controls.");

  await list.getByRole("button", { name: "Resume Heartbeat" }).click();
  await page.getByText("System routine resumed", { exact: true }).waitFor();
  await list.getByText(/^Next check /).nth(1).waitFor();
});

test("admins turn on out-of-office cover, members see why they cannot", async t => {
  const admin = await t.user("Robin"), team = await t.team(admin, "Paper Kite"), member = await joinAsMember(t, admin, team);
  const open = async page => {
    await page.goto("/members");
    await page.getByRole("tab", { name: "Settings", exact: true }).click();
    const cover = page.getByRole("switch", { name: "Cover for out-of-office teammates" });
    await cover.waitFor();
    return cover;
  };
  const page = await t.page(admin), cover = await open(page);
  t.assert.equal(await cover.getAttribute("aria-checked"), "false", "off by default");
  const saved = page.waitForResponse(response => response.url().endsWith("/team") && response.request().method() === "PATCH");
  await cover.click();
  t.assert.equal((await saved).status(), 200);
  await page.getByRole("switch", { name: "Cover for out-of-office teammates", checked: true }).waitFor();
  await shot(t, page, "ooo-toggle", "An admin turns on cover for out-of-office teammates.");
  const reloaded = await open(page);
  t.assert.equal(await reloaded.getAttribute("aria-checked"), "true", "the choice is stored");

  const phone = await t.page(member, { viewport: PHONE }), locked = await open(phone);
  t.assert.equal(await locked.isDisabled(), true);
  await phone.getByText("Ask a team admin to let Waka cover questions aimed at out-of-office teammates.").waitFor();
  t.assert.ok(await fits(phone));
  await shot(t, phone, "ooo-toggle-mobile", "A member sees the state and whom to ask on a 375 px screen.");
});

test("the page says when Waka is in no Slack channel it can read, and links admins to adding one", async t => {
  const admin = await t.user("Robin"), team = await t.team(admin, "Paper Kite"), member = await joinAsMember(t, admin, team);
  const active = { status: "active", pauseReason: null, lastRunAt: null, nextEligibleAt: "2027-01-04T08:00:00.000Z" };
  const open = async (user, viewport) => {
    const page = await t.page(user, { viewport });
    await page.route("**/api/orgs/" + team.id + "/proactive-routines", route => route.fulfill({ json: {
      timeZone: "Europe/Berlin", chatConnected: true, canManage: user === admin, noSlackChannels: true,
      items: [{ kind: "heartbeat", title: "Heartbeat", description: "Looks for stuck work.", ...active },
        { kind: "workflow_discovery", title: "Workflow Discovery", description: "Looks for repeated work.", ...active, status: "paused", pauseReason: "not_enabled", nextEligibleAt: null }],
    } }));
    await page.goto("/reminders");
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    await page.getByRole("combobox", { name: "Filter by trigger", exact: true }).click();
    await page.getByRole("option", { name: "System routines" }).click();
    await page.keyboard.press("Escape");
    const list = page.getByRole("list", { name: "System routines" });
    await list.getByText("Waka has not joined a public Slack channel of your team yet").waitFor();
    t.assert.ok(await fits(page));
    return { page, links: list.getByRole("link", { name: "Add to channels" }) };
  };
  for (const [name, viewport] of [["system-routines-no-channels", { width: 1280, height: 800 }], ["system-routines-no-channels-mobile", PHONE]]) {
    const { page, links } = await open(admin, viewport);
    t.assert.equal(await links.count(), 1, "only the routine that runs needs channels");
    t.assert.equal(await links.getAttribute("href"), "/channels/slack");
    await shot(t, page, name, "Waka is in no channel these checks can read. The link leads to Add to channels.");
  }
  const { page, links } = await open(member, PHONE);
  t.assert.equal(await links.count(), 0, "only admins can add Waka to channels");
  await shot(t, page, "system-routines-no-channels-member", "A member reads the same sentence, without the link.");
});
