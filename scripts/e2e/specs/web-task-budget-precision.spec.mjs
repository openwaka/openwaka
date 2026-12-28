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

test("web: with billing on, a task budget is shown and edited in credits", async t => {
  const user = await t.user("Credits owner");
  const team = await t.team(user, "Credits inventory");
  const path = "/api/orgs/" + team.id + "/reminders";
  const page = await t.page(user);
  const { reminder } = await t.api(user, path, { method: "POST", body: {
    title: "Inventory check", instruction: "Check stock", platform: "web", aisaBudgetMicros: 123456,
    schedule: { kind: "weekly", time: "14:00", weekdays: [1] },
  } });
  const budget = async () => Number((await t.query('select "aisaBudgetMicros" from reminder where id=$1', [reminder.id]))[0].aisaBudgetMicros);
  const form = page.getByRole("dialog"), input = form.getByLabel("AIsa data budget per run (credits, optional)");
  const save = async () => {
    const response = page.waitForResponse(r => r.url().endsWith(path + "/" + reminder.id) && r.request().method() === "PATCH");
    await form.getByRole("button", { name: "Save automation" }).click();
    t.assert.equal((await response).status(), 200);
    await form.waitFor({ state: "hidden" });
  };
  await page.goto("/reminders/" + reminder.id);
  // US$0.123456 is 49.4 credits, shown as 50.
  await page.getByText("AIsa budget: 50 credits/run", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  t.assert.equal(await input.inputValue(), "50");
  await form.getByLabel("Title").fill("Renamed inventory check");
  await save();
  t.assert.equal(await budget(), 123456, "saving another field keeps the exact budget");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await input.fill("200");
  await t.screenshot(page, "credits-form", { caption: "The task form takes the budget in credits." });
  await save();
  t.assert.equal(await budget(), 500000);
  await page.getByText("AIsa budget: 200 credits/run", { exact: true }).waitFor();
  await t.screenshot(page, "credits-detail", { caption: "The task detail shows the new budget in credits." });
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000, billing: true });
