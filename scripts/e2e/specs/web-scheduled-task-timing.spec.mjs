import { test } from "../harness.mjs";

test("web: every day of a future week includes all high-frequency task runs", async (t) => {
  const user = await t.user("Planner");
  const team = await t.team(user, "Calendar");
  await t.query('UPDATE "user" SET "timeZone" = $1 WHERE id = $2', ["UTC", user.userId]);
  for (const everyMinutes of [10, 30]) {
    await t.api(user, `/api/orgs/${team.id}/reminders`, {
      method: "POST",
      body: {
        title: `Every ${everyMinutes} minutes`, instruction: "Review orders", platform: "web",
        schedule: { kind: "interval", everyMinutes, at: "2026-01-01T00:00" },
      },
    });
  }
  const page = await t.page(user, { timezoneId: "UTC", viewport: { width: 1440, height: 920 } });
  await page.goto("/reminders");
  await page.getByRole("tab", { name: "Calendar", exact: true }).click();
  await page.getByRole("button", { name: "Next week" }).click();
  await page.getByRole("link", { name: /144 runs.*Every 10 minutes/ }).last().waitFor();
  for (const name of [/144 runs.*Every 10 minutes/, /48 runs.*Every 30 minutes/]) {
    t.assert.equal(await page.getByRole("link", { name }).count(), 7);
  }
  await t.screenshot(page, "weekly-intervals", { caption: "Each day of the UTC week contains 144 ten-minute runs and 48 thirty-minute runs." });
  t.assert.deepEqual(page.errors, []);
  // Specs share a database, and others count the runs of a tick: do not leave these tasks to come due.
  await t.query('DELETE FROM reminder WHERE "organizationId" = $1', [team.id]);
}, { timeout: 90_000 });

test("web: duplicating a future task preserves its instant while the browser is abroad", async (t) => {
  const user = await t.user("Planner");
  const team = await t.team(user, "Calendar");
  const zone = "America/Los_Angeles";
  await t.query('UPDATE "user" SET "timeZone" = $1 WHERE id = $2', [zone, user.userId]);
  const at = new Intl.DateTimeFormat("sv-SE", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(new Date(Date.now() + 3 * 3_600_000)).replace(" ", "T");
  const path = `/api/orgs/${team.id}/reminders`;
  const { reminder } = await t.api(user, path, {
    method: "POST", body: { title: "Customer follow-up", instruction: "Review orders", platform: "web", schedule: { kind: "once", at } },
  });
  const page = await t.page(user, { timezoneId: "Asia/Shanghai" });
  await page.goto(`/reminders/${reminder.id}`);
  await page.getByRole("button", { name: "More actions" }).last().click();
  await page.getByRole("menuitem", { name: "Duplicate" }).click();
  const dialog = page.getByRole("dialog");
  t.assert.equal(await dialog.locator('input[type="datetime-local"]').inputValue(), at);
  await dialog.getByText(zone, { exact: false }).waitFor();
  await t.screenshot(page, "copy-time", { caption: "The copy retains the future Los Angeles time while the browser uses Shanghai time." });
  await dialog.getByRole("button", { name: "Create automation" }).click();
  await dialog.waitFor({ state: "hidden" });
  const { items } = await t.api(user, path);
  t.assert.equal(items.find((item) => item.title === "Customer follow-up (copy)")?.nextRunAt, reminder.nextRunAt);
  t.assert.deepEqual(page.errors, []);
}, { timeout: 90_000 });

test("web: preview follows the draft and the task zone across the spring clock change", async t => {
  const user = await t.user("Planner");
  const team = await t.team(user, "Calendar");
  const zone = "America/New_York";
  await t.query('UPDATE "user" SET "timeZone" = $1 WHERE id = $2', [zone, user.userId]);
  const page = await t.page(user, { timezoneId: "Asia/Shanghai", viewport: { width: 1360, height: 900 } });
  await page.clock.setFixedTime(new Date("2027-03-14T06:30:00Z"));
  await page.goto("/reminders");
  await page.getByRole("button", { name: "New automation", exact: true }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Title").fill("Morning report");
  await dialog.getByLabel("What should Setall do?").fill("Summarize yesterday's orders.");
  const repeat = async name => {
    await dialog.getByRole("combobox", { name: "Repeats" }).click();
    await page.getByRole("option", { name, exact: true }).click();
  };
  const line = dialog.locator('p[aria-live="polite"]');
  const check = async when => {
    await line.getByText(when + " → Private Web chat with Setall", { exact: true }).waitFor();
    t.assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  };
  await repeat("Once");
  await dialog.locator("#reminder-at").fill("2027-03-14T02:30");
  await check("First run Mar 14, 03:30 (America/New_York)");
  await t.screenshot(page, "create-once", { caption: "New York skips 02:30. The task will run at 03:30 in the private web chat." });
  await repeat("Every N minutes");
  await check("First run Mar 14, 03:30 (America/New_York)");
  await dialog.locator("#reminder-every").fill("90");
  await check("First run Mar 14, 04:00 (America/New_York)");
  await repeat("Monthly");
  await dialog.locator("#reminder-day").fill("31");
  await check("First run Mar 31, 09:00 (America/New_York)");
  await repeat("Weekly");
  await check("First run Mar 15, 09:00 (America/New_York)");
  await page.setViewportSize({ width: 390, height: 844 });
  await check("First run Mar 15, 09:00 (America/New_York)");
  await t.screenshot(page, "create-weekly-phone", { caption: "The weekly preview wraps on a phone without hiding the destination." });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  const path = `/api/orgs/${team.id}/reminders`;
  const { reminder } = await t.api(user, path, {
    method: "POST", body: { title: "Morning report", instruction: "Summarize yesterday's orders.", platform: "web",
      schedule: { kind: "weekly", weekdays: [1], time: "09:00" } },
  });
  await t.query('UPDATE "user" SET "timeZone" = $1 WHERE id = $2', ["Europe/Berlin", user.userId]);
  await page.goto(`/reminders/${reminder.id}`);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await check("Next: Mar 15, 09:00 (America/New_York)");
  await dialog.locator("#reminder-time").fill("10:15");
  await check("Next: Mar 15, 10:15 (America/New_York)");
  await t.screenshot(page, "edit-phone", { caption: "Editing keeps New York time even after the member switches to Berlin." });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.getByRole("button", { name: "More actions" }).last().click();
  await page.getByRole("menuitem", { name: "Duplicate" }).click();
  await check("First run Mar 15, 09:00 (Europe/Berlin)");
  await t.screenshot(page, "duplicate-weekly", { caption: "A new weekly copy uses the member's current time zone." });
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });
