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
  await dialog.getByRole("button", { name: "Create task" }).click();
  await dialog.waitFor({ state: "hidden" });
  const { items } = await t.api(user, path);
  t.assert.equal(items.find((item) => item.title === "Customer follow-up (copy)")?.nextRunAt, reminder.nextRunAt);
  t.assert.deepEqual(page.errors, []);
}, { timeout: 90_000 });
