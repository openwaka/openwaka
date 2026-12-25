// Default time zone: an account with no saved zone sees the browser's zone, not Asia/Shanghai, and nothing is saved for it.
import { test } from "../harness.mjs";

async function savedZone(t, userId) {
  const [row] = await t.query('select "timeZone" from "user" where id = $1', [userId]);
  return row.timeZone;
}

test("time zone: with no saved zone, Profile and the task form show the browser's zone", async (t) => {
  const owner = await t.user("Sao Paulo Owner");
  await t.team(owner, "Sao Paulo Team");
  t.assert.equal(await savedZone(t, owner.userId), null, "API sign-in does not set a time zone");

  const page = await t.page(owner, { timezoneId: "America/Sao_Paulo" });
  // Keep the account unset for this check: hold back the first-visit report that fills the zone from the browser.
  await page.route("**/api/auth/update-user", (route) => route.abort());

  await page.goto("/account");
  const picker = page.getByRole("combobox", { name: "Time zone" });
  await picker.waitFor({ timeout: 60_000 });
  await t.waitFor(async () => /Sao Paulo/.test(await picker.innerText()), { message: "Profile shows the browser zone" });
  t.assert.doesNotMatch(await picker.innerText(), /Shanghai/);
  await t.screenshot(page, "profile-time-zone", {
    caption: "账号还没保存时区：个人资料页的时区显示浏览器的时区（圣保罗），不再默认上海。",
  });

  await page.goto("/reminders");
  await page.getByRole("button", { name: "New automation", exact: true }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/^First run .+ \(America\/Sao_Paulo\)/).waitFor();
  t.assert.ok(!(await dialog.innerText()).includes("Asia/Shanghai"));
  await t.screenshot(page, "task-form-time-zone", { caption: "新建定时任务表单：时间按浏览器的时区（America/Sao_Paulo）填写。" });

  t.assert.equal(await savedZone(t, owner.userId), null, "showing the default saves nothing");
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });
