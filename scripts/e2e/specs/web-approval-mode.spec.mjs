import { randomUUID } from "node:crypto";
import { test } from "../harness.mjs";

test("web: an admin picks the team's approval mode, connected tools follow it and members only read it", async t => {
  const admin = await t.user("Alex Chen");
  const team = await t.team(admin, "Northwind");
  const member = await t.member(admin, team, "Maya Silva");
  const id = randomUUID();
  await t.query(
    `INSERT INTO connection (id, "organizationId", provider, "accountLabel", status, "connectedByUserId",
      "connectedAccountId", "remoteProjectId", "providerConfigId", "remoteUserId", "updatedAt")
     VALUES ($1, $2, 'linear', 'Product team', 'active', $3, 'ca_issues', 'proj-e2e', 'pc_linear', $2, now())`,
    [id, team.id, admin.userId],
  );
  t.connector.addActions([["linear.update_issue", "Update an issue."], ["linear.create_comment", "Create a comment on an issue."]].map(([actionId, description]) =>
    ({ actionId, service: "linear", operationType: "write", description, inputSchema: { type: "object", properties: {} } })));
  const page = await t.page(admin, { viewport: { width: 1280, height: 860 } });
  const mode = (screen, name = "Approval mode") => screen.getByRole("combobox", { name });
  const settings = async (screen, name = "Settings") => {
    await screen.goto("/members");
    await screen.getByRole("tab", { name }).click();
  };
  const pick = async option => {
    await mode(page).click();
    const saved = page.waitForResponse(r => r.url().endsWith("/team") && r.request().method() === "PATCH");
    await page.getByRole("option", { name: option, exact: true }).click();
    t.assert.equal((await saved).status(), 200);
    await mode(page).filter({ hasText: option }).waitFor();
  };
  const tool = async (name, state) => {
    await page.goto("/connector/linear/" + id + "?tab=tools");
    await page.getByRole("group", { name, exact: true }).getByRole("button", { name: state, pressed: true }).waitFor();
  };
  await settings(page);
  await mode(page).filter({ hasText: "Standard" }).waitFor();
  await t.screenshot(page, "standard", { caption: "A team that never chose a mode is on Standard." });
  await mode(page).click();
  await page.getByRole("option", { name: "Autonomous" }).waitFor();
  await t.screenshot(page, "options", { caption: "The four modes." });
  await page.keyboard.press("Escape");
  await tool("Update issue", "Auto");
  await settings(page);
  await pick("Manual");
  await t.screenshot(page, "manual", { caption: "Manual asks before every change." });
  await tool("Update issue", "Ask");
  await tool("List issues", "Auto");
  await tool("Delete issue", "Ask");
  await t.screenshot(page, "tools-manual", { caption: "Tools without their own setting follow the mode." });

  const self = await t.page(member);
  await settings(self);
  await mode(self).filter({ hasText: "Manual" }).waitFor();
  t.assert.ok(await mode(self).isDisabled());
  await t.screenshot(self, "member", { caption: "A member sees the mode and cannot change it." });

  await settings(page);
  await pick("Autonomous");
  await page.getByText(/Waka can send internally.*asks before sending outside or to 10 or more people/).waitFor();
  await t.screenshot(page, "autonomous", { caption: "Autonomous explains which changes still need a person." });
  await tool("Update issue", "Auto");
  await tool("Create comment", "Auto");
  await tool("Delete issue", "Ask");
  await page.getByText("Your team uses Autonomous mode.").waitFor();
  await t.screenshot(page, "tools-autonomous", { caption: "The Tools tab says what automations still need." });
  await settings(page);
  await pick("Standard");
  await tool("Update issue", "Auto");
  await tool("Create comment", "Ask");
  t.assert.equal((await t.query("SELECT metadata FROM organization WHERE id=$1", [team.id]))[0].metadata, "{}");

  await t.query('UPDATE "user" SET locale=$1 WHERE id IN ($2, $3)', ["zh", admin.userId, member.userId]);
  const zh = await t.page(admin, { locale: "zh", viewport: { width: 1280, height: 860 } });
  await settings(zh, "设置");
  await mode(zh, "审批模式").click();
  for (const name of ["标准", "自主", "严格", "手动"]) await zh.getByRole("option", { name, exact: true }).waitFor();
  await t.screenshot(zh, "options-zh", { caption: "The four modes in Chinese." });
  const selfZh = await t.page(member, { locale: "zh" });
  await settings(selfZh, "设置");
  await mode(selfZh, "审批模式").filter({ hasText: "标准" }).waitFor();
  t.assert.ok(await mode(selfZh, "审批模式").isDisabled());
  await t.screenshot(selfZh, "member-zh", { caption: "A member's read-only view in Chinese." });

  await t.query('UPDATE "user" SET locale=$1 WHERE id=$2', ["de", admin.userId]);
  const mobile = await t.page(admin, { locale: "de", viewport: { width: 375, height: 812 } });
  await settings(mobile, "Einstellungen");
  await mode(mobile, "Freigabemodus").waitFor();
  const box = await mode(mobile, "Freigabemodus").boundingBox();
  t.assert.ok(box.x >= 0 && box.x + box.width <= 375);
  await t.screenshot(mobile, "mobile-de", { caption: "The setting fits a 375-pixel screen in German." });
  for (const screen of [page, self, zh, selfZh, mobile]) t.assert.deepEqual(screen.errors, []);
}, { timeout: 150_000 });
