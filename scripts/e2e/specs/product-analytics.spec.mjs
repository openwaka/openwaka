import { test } from "../harness.mjs";
import { visitorPage } from "../analytics-page.mjs";

test("product analytics: group invitations and joins without sharing email or links", async t => {
  const admin = await t.user("Admin");
  const team = await t.team(admin, "Shared team");
  const member = await t.member(admin, team, "Invitee");
  const second = await t.user("Link visitor");
  const { token } = await t.api(admin, `/api/orgs/${team.id}/invite-link`, { method: "POST" });
  await t.api(second, `/api/join/${token}`, { method: "POST" });
  const email = t.uid("member-") + "@example.test";
  await t.api(admin, `/api/orgs/${team.id}/invitations/batch`, { method: "POST", body: { emails: [email, email], role: "member" } });
  const invitationEvents = () => t.posthog.events.filter(e => e.properties.org_id === team.id &&
    ["waka_member_invited", "waka_invite_accepted"].includes(e.event));
  await t.waitFor(() => invitationEvents().length >= 4, { timeout: 15_000, message: "invite, batch and accept events" });
  const rows = invitationEvents();
  t.assert.deepEqual(rows.map(e => [e.event, e.distinct_id, e.properties.method]).sort(), [
    ["waka_member_invited", admin.userId, "email"], ["waka_member_invited", admin.userId, "email"],
    ["waka_invite_accepted", member.userId, "email"], ["waka_invite_accepted", second.userId, "link"],
  ].sort());
  for (const e of rows) t.assert.equal(e.properties.$groups.team, team.id);
  for (const value of [token, email, member.email, second.email]) t.assert.ok(!JSON.stringify(rows).includes(value));
});

test("product analytics: a browser setup click belongs to this team without personal input", async t => {
  const user = await t.user("Setup owner");
  const team = await t.team(user, "Setup test");
  const page = await visitorPage(t, user);
  await page.goto("/setup?prompt=private-intent");
  await page.getByRole("link", { name: "Invite", exact: true }).click();
  const click = await t.waitFor(() => t.posthog.events.find(e => e.event === "waka_setup_step_clicked" && e.properties.org_id === team.id),
    { message: "setup click", timeout: 20_000 });
  t.assert.equal(click.properties.$groups.team, team.id);
  t.assert.equal(click.properties.step, "team");
  t.assert.ok(!JSON.stringify(click).includes("private-intent"));
  t.assert.deepEqual(page.errors, []);
});

test("product analytics: privacy notice describes team-level measurement", async t => {
  for (const [path, text] of [
    ["/privacy", "We also measure product use by team"],
    ["/zh/privacy", "我们也按团队统计产品使用情况"],
    ["/pt-br/privacy", "Também medimos o uso do produto por equipe"],
  ]) {
    const page = await t.page(null, { viewport: { width: 1280, height: 900 } });
    await page.goto(path + "#subprocessors");
    const paragraph = page.getByText(text, { exact: false }).first();
    await paragraph.waitFor();
    await paragraph.evaluate(element => element.scrollIntoView({ block: "center" }));
    await t.screenshot(page, "privacy-" + (path.split("/")[1] || "en"), { caption: "Product analytics, agent tracing and data categories on " + path });
    t.assert.deepEqual(page.errors, []);
  }
});
