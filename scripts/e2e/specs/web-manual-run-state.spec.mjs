// A repeat Run now request follows the same occurrence, even with a newer scheduled run.
import { test } from "../harness.mjs";

test("web: repeat Run now shows the existing manual run and stops polling after it ends", async (t) => {
  const owner = await t.user("Manual Run Owner");
  const team = await t.team(owner, "Manual Runs");
  const tasksPath = `/api/orgs/${team.id}/reminders`;
  const { reminder } = await t.api(owner, tasksPath, {
    method: "POST",
    body: {
      title: "Weekly report", instruction: "Prepare the report", platform: "web",
      schedule: { kind: "weekly", time: "09:00", weekdays: [1] },
    },
  });

  const page = await t.page(owner);
  const path = `${tasksPath}/${reminder.id}`;
  async function clickRun(name) {
    const [response] = await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === `${path}/run`),
      page.getByRole("button", { name, exact: true }).click(),
    ]);
    return { code: response.status(), body: await response.json() };
  }

  await page.goto("/reminders");
  const { code, body: first } = await clickRun("Run Weekly report now");
  t.assert.equal(code, 201);
  t.assert.equal(first.reused, false);
  const selected = page.getByRole("tabpanel").locator('li[aria-current="true"]');
  await selected.getByText("Pending", { exact: true }).waitFor();
  t.assert.equal(new URL(page.url()).searchParams.get("run"), first.occurrenceId);

  const pending = await clickRun("Run now");
  t.assert.deepEqual(pending, { code: 200, body: { ...first, reused: true } });
  await page.getByText("Existing run · Pending", { exact: true }).waitFor();
  t.assert.equal(await page.getByRole("tabpanel").getByRole("listitem").count(), 1);
  await t.screenshot(page, "existing-pending-run", { caption: "A second click returns the same pending run and displays it once." });

  // Keep a newer, unrelated scheduled run pending while the manual run finishes.
  await t.query(`insert into reminder_occurrence (id, "reminderId", "scheduledAt", status)
    values ($1, $2, now() + interval '1 second', 'pending')`, [t.uid("scheduled-"), reminder.id]);
  await t.query("update reminder_occurrence set status = 'failed', error = 'chat_lookup_failed' where id = $1", [first.occurrenceId]);
  await selected.getByText("Failed", { exact: true }).waitFor({ timeout: 20_000 });
  const failed = await clickRun("Run now");
  t.assert.deepEqual(failed, { code: 200, body: { ...first, reused: true, deferred: false, status: "failed" } });
  await page.getByText("Existing run · Failed", { exact: true }).waitFor();
  await selected.getByText("Failed", { exact: true }).waitFor();
  const scheduled = page.getByRole("listitem").filter({ hasText: "Scheduled" });
  await scheduled.getByText("Pending", { exact: true }).waitFor();
  await t.screenshot(page, "existing-failed-run", { caption: "The selected manual run failed. Its retry shows that result while a separate scheduled run remains pending." });

  const [count] = await t.query('select count(*)::int as n from reminder_occurrence where "reminderId" = $1 and trigger = $2', [reminder.id, "manual"]);
  t.assert.equal(count.n, 1);
  // The retry refreshes detail once. Over two polling intervals, no recurring reads should follow it.
  let reads = 0;
  page.on("request", (request) => {
    if (request.method() === "GET" && new URL(request.url()).pathname === path) reads++;
  });
  await new Promise((resolve) => setTimeout(resolve, 11_000));
  t.assert.ok(reads <= 1, `terminal manual run caused ${reads} detail requests`);
  t.assert.deepEqual(page.errors, []);
  // Tests in one part share a database, and the next scheduler tick there would start this pending run.
  await t.query("delete from reminder where id = $1", [reminder.id]);
}, { timeout: 120_000 });
