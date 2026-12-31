// Cover batch email invitations, resending and reusable links (generation, reset and join).
import { test } from "../harness.mjs";

test("members: invite several emails, resend one, and join with the reset invite link", async (t) => {
  const admin = await t.user("Iris");
  const team = await t.team(admin, "Iris Team");
  const page = await t.page(admin);
  const first = `${t.uid("e2e-a-")}@example.test`;
  const second = `${t.uid("e2e-b-")}@example.test`;

  await page.goto("/members");
  await page.getByRole("button", { name: "Invite people" }).click({ timeout: 60_000 });
  t.assert.equal(await page.getByText("Email isn't ready", { exact: false }).count(), 0);
  t.assert.equal(await page.locator("#invite-email-count").textContent(), "0 / 20");

  // Live count validation: entering 21 unique addresses warns immediately and disables submit.
  const tooManyEmails = Array.from({ length: 21 }, (_, idx) => `${t.uid(`e2e-cap-${idx}-`)}@example.test`).join(", ");
  await page.locator("#invite-email").fill(tooManyEmails);
  t.assert.equal(await page.locator("#invite-email-count").textContent(), "21 / 20");
  await page.getByText("Invite up to 20 emails at a time").waitFor();
  t.assert.equal(await page.getByRole("button", { name: "Send invitation" }).isDisabled(), true);
  await t.screenshot(page, "invite-batch-over-limit", { caption: "粘贴超过 20 个唯一邮箱时，前端实时显示 21 / 20、标红超限提醒并禁用发送按钮。" });

  await page.locator("#invite-email").fill(`${first}, nope`);
  t.assert.equal(await page.locator("#invite-email-count").textContent(), "1 / 20");
  t.assert.equal(await page.getByRole("button", { name: "Send invitation" }).isDisabled(), false);
  await page.getByRole("button", { name: "Send invitation" }).click();
  await page.getByText("Not emails: nope").waitFor();

  let batchCalls = 0;
  let singleCalls = 0;
  const onRequest = (req) => {
    if (req.method() !== "POST") return;
    if (req.url().endsWith(`/api/orgs/${team.id}/invitations/batch`)) batchCalls += 1;
    if (req.url().endsWith("/api/auth/organization/invite-member")) singleCalls += 1;
  };
  page.on("request", onRequest);
  await page.locator("#invite-email").fill(`${first}\n${second.toUpperCase()}, ${first}`);
  t.assert.equal(await page.locator("#invite-email-count").textContent(), "2 / 20");
  await page.getByRole("button", { name: "Send invitation" }).click();
  await page.getByRole("heading", { name: "Invited 2" }).waitFor();
  page.off("request", onRequest);
  t.assert.equal(batchCalls, 1);
  t.assert.equal(singleCalls, 0);
  t.assert.equal(await page.locator('ul[aria-label="Invitations"] li').count(), 2);
  await t.screenshot(page, "invite-batch-result", { caption: "多个邮箱通过单次批量接口提交，逐条展示邀请结果与链接。" });
  const invited = await t.query(`select email from invitation where "organizationId" = $1 and status = 'pending' order by email`, [team.id]);
  t.assert.deepEqual(invited.map((row) => row.email), [first, second].sort());
  const message = await t.mail.waitFor((mail) => mail.to === first, { message: "invitation email" });
  t.assert.equal(message.from, "Setall <noreply@e2e.example.test>");
  await page.getByRole("button", { name: "Done" }).click();

  await page.getByRole("tab", { name: /Invites/ }).click();
  const row = (email) => page.locator("li", { hasText: email });
  const act = async (email, item) => {
    await page.getByRole("button", { name: `Actions for ${email}` }).click();
    await page.getByRole("menuitem", { name: item }).click();
  };
  await act(first, "Resend");
  await row(first).getByText("Sent again").waitFor();

  const inviteApi = "**/api/auth/organization/invite-member";
  const batchInviteApi = `**/api/orgs/${team.id}/invitations/batch`;
  const atLimit = (route) => route.fulfill({ status: 429, json: { code: "invite_daily_limit" } });
  const batchAtLimit = (route) => route.fulfill({
    status: 200,
    json: {
      results: [
        { email: (route.request().postDataJSON()?.emails ?? [])[0] ?? "", id: null, error: { code: "invite_daily_limit", status: 429 } },
      ],
    },
  });
  const limitCopy = "Your team has sent 50 invitation emails in the last 24 hours. Try again later, or copy the invite link instead.";
  await page.route(inviteApi, atLimit);
  await page.route(batchInviteApi, batchAtLimit);
  await act(first, "Resend");
  await row(first).getByRole("alert").filter({ hasText: limitCopy }).waitFor();
  await t.screenshot(page, "resend-failed", { caption: "重发失败时，原因写在这一行下面。" });

  await page.getByRole("button", { name: "Invite people" }).click();
  const third = `${t.uid("e2e-c-")}@example.test`;
  await page.locator("#invite-email").fill(third);
  await page.getByRole("button", { name: "Send invitation" }).click();
  await page.getByRole("dialog").getByText(limitCopy).waitFor();
  t.assert.equal(await page.locator("#invite-email").inputValue(), third, "the address is still there to try again");
  await t.screenshot(page, "invite-email-limit", { caption: "达到团队 24 小时邮件上限后，可以复制邀请链接继续邀请。" });
  await page.unroute(inviteApi, atLimit);
  await page.unroute(batchInviteApi, batchAtLimit);

  // One of two fails: only that one goes back into the form, with the role that was chosen.
  const oneFails = (route) => route.fulfill({ status: 200, json: { results: [
    { email: first, id: "sent", error: null }, { email: third, id: null, error: { code: "invite_daily_limit", status: 429 } },
  ] } });
  await page.route(batchInviteApi, oneFails);
  await page.locator("#invite-email").fill(`${first}, ${third}`);
  await page.getByRole("combobox", { name: "Role" }).click();
  await page.getByRole("option", { name: "Admin" }).click();
  await page.getByText("Admins can see billing, manage members and delete the team.").waitFor();
  await page.getByRole("button", { name: "Send invitation" }).click();
  await page.getByRole("heading", { name: "Invited 1 of 2" }).waitFor();
  await page.getByRole("button", { name: "Try the failed ones again" }).click();
  t.assert.equal(await page.locator("#invite-email").inputValue(), third);
  t.assert.match(await page.getByRole("combobox", { name: "Role" }).innerText(), /Admin/);
  await page.unroute(batchInviteApi, oneFails);
  await page.getByRole("button", { name: "Cancel" }).click();

  // Revoking breaks the link the person already has, so it asks first.
  const revoked = () => t.query(`select status from invitation where "organizationId" = $1 and email = $2`, [team.id, second]);
  const question = page.getByRole("alertdialog");
  await act(second, "Revoke");
  await question.getByText(`Revoke the invitation for ${second}?`).waitFor();
  await t.screenshot(page, "revoke-confirm", { caption: "撤销邀请先问一次，写明链接会立刻失效。" });
  await question.getByRole("button", { name: "Cancel" }).click();
  t.assert.deepEqual(await revoked(), [{ status: "pending" }]);
  await act(second, "Revoke");
  await question.getByRole("button", { name: "Revoke" }).click();
  await row(second).waitFor({ state: "detached" });
  t.assert.deepEqual(await revoked(), [{ status: "canceled" }]);

  await page.getByRole("button", { name: "Invite people" }).click();
  await page.getByRole("tab", { name: "Invite link" }).click();
  await page.getByRole("button", { name: "Create link" }).click();
  const field = page.getByRole("textbox", { name: "Invite link" });
  await field.waitFor();
  const oldLink = await field.inputValue();
  await page.getByRole("button", { name: "Reset" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Reset" }).click();
  await question.waitFor({ state: "detached" });
  const link = await field.inputValue();
  t.assert.notEqual(link, oldLink);
  await t.screenshot(page, "invite-link");

  const joiner = await t.user("Jay");
  const joinPage = await t.page(joiner);
  await joinPage.goto(new URL(oldLink).pathname);
  await joinPage.getByText("This invite link no longer works").waitFor({ timeout: 60_000 });
  await joinPage.goto(new URL(link).pathname);
  await joinPage.getByRole("button", { name: "Join team" }).click({ timeout: 60_000 });
  // Joining takes the user directly to web chat.
  await joinPage.waitForURL((url) => url.pathname === "/chat", { timeout: 60_000 });
  const [joined] = await t.query(`select role from member where "organizationId" = $1 and "userId" = $2`, [team.id, joiner.userId]);
  t.assert.equal(joined?.role, "member");
  const invitations = await joinPage.request.get(`${t.stack.webUrl}/api/auth/organization/list-invitations?organizationId=${team.id}`);
  t.assert.equal(invitations.status(), 403);
  const full = await joinPage.request.get(`${t.stack.webUrl}/api/auth/organization/get-full-organization?organizationId=${team.id}`);
  t.assert.deepEqual((await full.json()).invitations, []);

  // Making someone an admin asks once and says what it allows. Going back to member does not ask.
  const roleOf = async () => (await t.query(`select role from member where "organizationId" = $1 and "userId" = $2`, [team.id, joiner.userId]))[0]?.role;
  await page.goto("/members");
  const jay = page.getByRole("row", { name: /Jay/ });
  await jay.getByRole("combobox", { name: "Role" }).click({ timeout: 60_000 });
  await page.getByRole("option", { name: "Admin" }).click();
  await question.getByText("Make Jay an admin?").waitFor();
  await t.screenshot(page, "admin-confirm", { caption: "升为管理员时确认一次，写明能看账单、能删团队。" });
  t.assert.equal(await roleOf(), "member");
  await question.getByRole("button", { name: "Make admin" }).click();
  await jay.getByRole("combobox", { name: "Role" }).filter({ hasText: "Admin" }).waitFor();
  t.assert.equal(await roleOf(), "admin");
  await jay.getByRole("combobox", { name: "Role" }).click();
  await page.getByRole("option", { name: "Member" }).click();
  await t.waitFor(async () => await roleOf() === "member", { message: "the role to go back without a question" });

  // Turning the link off asks too.
  await page.getByRole("button", { name: "Invite people" }).click();
  await page.getByRole("tab", { name: "Invite link" }).click();
  await page.getByRole("button", { name: "Turn off link" }).click();
  await question.getByRole("button", { name: "Turn off link" }).click();
  await page.getByRole("button", { name: "Create link" }).waitFor();
  t.assert.deepEqual(page.errors.filter((text) => !/429/.test(text)), []);
  t.assert.deepEqual(joinPage.errors, []);
}, { timeout: 240_000 });

