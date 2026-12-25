import { test } from "../harness.mjs";

test("web: editing a task preserves micro-dollar budgets and only submits deliberate changes", async t => {
  const user = await t.user("Budget owner");
  const team = await t.team(user, "Inventory");
  const path = "/api/orgs/" + team.id + "/reminders";
  const page = await t.page(user);
  for (const [micros, shown] of [[123456, "0.123456"], [49, "0.000049"], [120000, "0.12"], [0, "0.00"], [null, ""]]) {
    const { reminder } = await t.api(user, path, { method: "POST", body: {
      title: "Inventory check", instruction: "Check stock", platform: "web", aisaBudgetMicros: micros,
      schedule: { kind: "weekly", time: "14:00", weekdays: [1] },
    } });
    await page.goto("/reminders/" + reminder.id);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const form = page.getByRole("dialog");
    const input = form.locator("#reminder-aisa-budget");
    if (micros !== null) t.assert.equal(await input.inputValue(), shown);
    if (micros === 49) {
      await input.fill("0.1");
      await input.fill(shown);
      await t.screenshot(page, "precise-limit", { caption: "The dialog keeps all six decimals, even for a budget smaller than one cent." });
    }
    await form.getByLabel("Title").fill("Renamed inventory check");
    const response = page.waitForResponse(r => r.url().endsWith(path + "/" + reminder.id) && r.request().method() === "PATCH");
    await form.getByRole("button", { name: "Save automation" }).click();
    const saved = await response;
    t.assert.equal(saved.status(), 200);
    t.assert.equal("aisaBudgetMicros" in saved.request().postDataJSON(), false);
    const [row] = await t.query('select "aisaBudgetMicros" from reminder where id=$1', [reminder.id]);
    t.assert.equal(row.aisaBudgetMicros === null ? null : Number(row.aisaBudgetMicros), micros);
    if (micros === 123456) {
      await form.waitFor({ state: "hidden" });
      await page.getByText("US$0.123456/run", { exact: false }).waitFor();
      await t.screenshot(page, "saved-limit", { caption: "The task detail shows the same per-run budget after a title edit." });
    }
  }
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });
