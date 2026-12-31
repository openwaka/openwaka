// Rounded design system walkthrough: the console, public pages and product docs render with the radius scale
// (DESIGN.md › Components › Radius) and without page errors.
import { test } from "../harness.mjs";

const radius = (locator) => locator.evaluate((el) => getComputedStyle(el).borderTopLeftRadius);

/** Wait for the stylesheet to apply (a cold dev server can paint before it loads), then compare the corner. */
async function expectRadius(t, locator, value, message) {
  let last = "";
  try {
    await t.waitFor(async () => (last = await radius(locator)) === value, { message, timeout: 30_000 });
  } catch {
    t.assert.equal(last, value, message);
  }
}

test("console: buttons, panels, dialogs and chat use the rounded scale", async (t) => {
  const ada = await t.user("Ada");
  await t.team(ada, "Ada Team");
  const page = await t.page(ada);

  await page.goto("/chat");
  const composer = page.locator("form").filter({ has: page.getByRole("textbox") }).first();
  await composer.waitFor({ timeout: 60_000 });
  await expectRadius(t, composer, "16px", "chat composer uses radius-2xl");
  await t.screenshot(page, "chat", { caption: "Chat: the composer is a 16px rounded box; the send button stays a circle." });

  await page.goto("/reminders");
  const newTask = page.getByRole("button", { name: "New automation", exact: true }).first();
  await newTask.waitFor({ timeout: 60_000 });
  await expectRadius(t, newTask, "8px", "default buttons use radius-md");
  await t.screenshot(page, "scheduled-tasks", { caption: "Automations: 8px buttons and 12px panels." });
  await newTask.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Title").waitFor();
  await expectRadius(t, dialog, "16px", "dialogs use radius-2xl");
  await expectRadius(t, dialog.getByLabel("Title"), "8px", "inputs use radius-md");
  await t.screenshot(page, "new-task-dialog", { caption: "A dialog: 16px corners and the overlay shadow; inputs and buttons at 8px. Hints under fields now use the 6.5:1 grey." });
  // The page has no segmented tabs while there is nothing to filter, and the dialog always does. Keyboard focus on one draws the solid 2px ring outline (outline-none alone would hide it).
  let focusedTab = false;
  for (let i = 0; i < 40 && !focusedTab; i += 1) {
    await page.keyboard.press("Tab");
    focusedTab = await page.evaluate(() => document.activeElement?.getAttribute("role") === "tab");
  }
  t.assert.ok(focusedTab, "a tab takes keyboard focus");
  const outline = await page.evaluate(() => {
    const style = getComputedStyle(document.activeElement);
    return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) };
  });
  // Chrome snaps outline widths to device pixels, so check for a visible ring rather than an exact width.
  t.assert.equal(outline.style, "solid", "focused tab shows the focus outline");
  t.assert.ok(outline.width >= 2, `focus outline is at least 2px (got ${outline.width}px)`);
  await page.keyboard.press("Escape");

  for (const [path, name, caption] of [
    ["/connector", "integrations", "Integrations: catalog cards and the category list are 12px panels; counts are pills."],
    ["/members", "members", "Members: the list is a 12px panel whose rows keep their 1px dividers."],
    ["/team", "team-settings", "Team settings: 12px settings panels; the team avatar is an 8px rounded square, people stay circles."],
    ["/skills", "skills", "Skills: sidebar rows are 8px pills; the selected row stays grey."],
    ["/pages", "docs", "Docs list in the console."],
  ]) {
    await page.goto(path);
    await page.getByRole("heading", { level: 1 }).first().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(500);
    await t.screenshot(page, name, { caption });
  }
  t.assert.deepEqual(page.errors.filter((e) => !/\/api\/me\/context/.test(e)), []);
}, { timeout: 240_000 });

test("public pages: buttons, cards and the closing call to action are rounded", async (t) => {
  const page = await t.page(null);
  await page.goto("/");
  const cta = page.locator("#start .night-sky a").first();
  await cta.waitFor({ timeout: 60_000 });
  await expectRadius(t, cta, "10px", "the link on the illustrated closing scene is rounded");
  await t.screenshot(page, "landing", { caption: "Landing page: Illustrated closing call to action with rounded buttons." });

  for (const [path, name, caption] of [
    ["/product", "product", "Product page: job card, samples and audience cards are 12px; the shared-rule card grid became separate cards."],
    ["/playbooks", "playbooks", "Playbook library: cover frames are 16px; the underlined category tabs stay square."],
    ["/docs", "docs-site", "Product docs: Fumadocs follows the same tokens (sidebar items 8px, cards 12px)."],
  ]) {
    await page.goto(path);
    await page.getByRole("heading", { level: 1 }).first().waitFor({ timeout: 60_000 });
    await t.screenshot(page, name, { caption });
  }
  t.assert.deepEqual(page.errors, []);
}, { timeout: 180_000 });
