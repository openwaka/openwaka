// Verify that OrgSwitcher stays within the viewport, scrolls cleanly across 20+ teams,
// keeps footer actions pinned and clickable on desktop and mobile, supports keyboard navigation,
// and leaves UserMenu unaffected.
import { randomUUID } from "node:crypto";

import { test } from "../harness.mjs";

async function seedExtraTeams(t, userId, count) {
  const suffix = randomUUID().slice(0, 8);
  for (let i = 2; i <= count; i += 1) {
    const label = String(i).padStart(2, "0");
    const orgId = `org_${suffix}_${label}`;
    const slug = `team-${suffix}-${label}`;
    const memberId = `mem_${suffix}_${label}`;
    await t.query(
      `insert into organization (id, name, slug, "createdAt") values ($1, $2, $3, now() + ($4 * interval '1 second'))`,
      [orgId, `Team ${label}`, slug, i],
    );
    await t.query(
      `insert into member (id, "organizationId", "userId", role, "createdAt") values ($1, $2, $3, 'member', now() + ($4 * interval '1 second'))`,
      [memberId, orgId, userId, i],
    );
  }
}

async function assertFullyInViewport(t, locator, viewport, label) {
  const box = await locator.boundingBox();
  t.assert.ok(box, `${label} has a bounding box`);
  t.assert.ok(box.y >= 0, `${label} top (${box.y}) is within viewport`);
  t.assert.ok(box.x >= 0, `${label} left (${box.x}) is within viewport`);
  t.assert.ok(box.y + box.height <= viewport.height + 1, `${label} bottom (${box.y + box.height}) fits in viewport height ${viewport.height}`);
  t.assert.ok(box.x + box.width <= viewport.width + 1, `${label} right (${box.x + box.width}) fits in viewport width ${viewport.width}`);
  return box;
}

test("org switcher: scrolls cleanly with 22 teams on desktop and mobile without hiding footer actions", async (t) => {
  const user = await t.user("Owen");
  await t.team(user, "Team 01");
  await seedExtraTeams(t, user.userId, 22);

  // --- Desktop (1280x800) ---
  const desktopViewport = { width: 1280, height: 800 };
  const page = await t.page(user, { viewport: desktopViewport });
  await page.goto("/chat", { timeout: 60_000 });

  const switcherBtn = page.getByRole("button", { name: "Current team" });
  await switcherBtn.waitFor({ timeout: 60_000 });
  await t.waitFor(async () => (await switcherBtn.innerText()).includes("Team 01"), {
    message: "desktop OrgSwitcher hydrated with Team 01",
    timeout: 30_000,
  });
  await switcherBtn.click();

  const menu = page.getByRole("menu", { name: "Current team" });
  await menu.waitFor({ timeout: 15_000 });
  await t.screenshot(page, "desktop-open-top", { caption: "Desktop 1280×800: OrgSwitcher open with 22 teams at scroll top." });

  await assertFullyInViewport(t, menu, desktopViewport, "desktop OrgSwitcher menu");

  const list = menu.getByTestId("org-switcher-list");
  await list.waitFor({ timeout: 10_000 });
  const listMetrics = await list.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }));
  t.assert.ok(
    listMetrics.scrollHeight > listMetrics.clientHeight,
    `desktop org list should scroll (scrollHeight=${listMetrics.scrollHeight}, clientHeight=${listMetrics.clientHeight})`,
  );
  t.assert.ok(
    listMetrics.scrollWidth <= listMetrics.clientWidth + 1,
    `desktop org list has no horizontal overflow (scrollWidth=${listMetrics.scrollWidth}, clientWidth=${listMetrics.clientWidth})`,
  );

  const createTeamLink = menu.getByRole("menuitem", { name: "Create team" });
  const manageAccountLink = menu.getByRole("menuitem", { name: "Manage account and teams" });
  await assertFullyInViewport(t, createTeamLink, desktopViewport, "desktop Create team (before scroll)");
  await assertFullyInViewport(t, manageAccountLink, desktopViewport, "desktop Manage account (before scroll)");

  // Keyboard ArrowDown navigation through the scrollable list keeps the highlighted item inside the viewport.
  for (let step = 0; step < 20; step += 1) {
    await page.keyboard.press("ArrowDown");
  }
  const highlighted = menu.locator("[data-highlighted]").first();
  await highlighted.waitFor({ timeout: 5_000 });
  const afterKeyScrollTop = await list.evaluate((el) => el.scrollTop);
  t.assert.ok(afterKeyScrollTop > 0, `ArrowDown navigation scrolled the org list (scrollTop=${afterKeyScrollTop})`);
  await assertFullyInViewport(t, highlighted, desktopViewport, "keyboard-highlighted org item");

  // Scroll to bottom of org list: footer actions remain pinned and visible, and Team 22 can be selected.
  await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await assertFullyInViewport(t, createTeamLink, desktopViewport, "desktop Create team (after scroll)");
  await assertFullyInViewport(t, manageAccountLink, desktopViewport, "desktop Manage account (after scroll)");
  const team22 = list.getByRole("menuitem", { name: /Team 22/ });
  await assertFullyInViewport(t, team22, desktopViewport, "desktop Team 22 item");
  await t.screenshot(page, "desktop-scrolled-bottom", { caption: "Desktop 1280×800: scrolled to Team 22 with footer actions pinned." });

  await team22.click();
  await page.getByText(/Switched to Team 22/).first().waitFor({ timeout: 15_000 });
  await t.waitFor(async () => (await switcherBtn.innerText()).includes("Team 22"), {
    message: "desktop OrgSwitcher trigger shows Team 22",
    timeout: 15_000,
  });

  // UserMenu regression check on desktop.
  const userMenuBtn = page.getByRole("button", { name: "Account menu" });
  await userMenuBtn.click();
  const userMenu = page.getByRole("menu", { name: "Account menu" });
  await userMenu.waitFor({ timeout: 10_000 });
  await assertFullyInViewport(t, userMenu, desktopViewport, "desktop UserMenu");
  await userMenu.getByRole("menuitem", { name: "Sign out" }).waitFor({ timeout: 5_000 });
  await page.keyboard.press("Escape");
  t.assert.deepEqual(page.errors, []);

  // --- Mobile (390x844) ---
  const mobileViewport = { width: 390, height: 844 };
  const mobilePage = await t.page(user, { viewport: mobileViewport });
  await mobilePage.goto("/chat", { timeout: 60_000 });
  const sidebarToggle = mobilePage.locator('[data-sidebar="trigger"]').first();
  await sidebarToggle.waitFor({ timeout: 60_000 });
  await sidebarToggle.click();

  const mobileSwitcherBtn = mobilePage.getByRole("button", { name: "Current team" });
  await mobileSwitcherBtn.waitFor({ timeout: 15_000 });
  await t.waitFor(async () => (await mobileSwitcherBtn.innerText()).includes("Team 22"), {
    message: "mobile OrgSwitcher hydrated with Team 22",
    timeout: 30_000,
  });
  await mobileSwitcherBtn.click();

  const mobileMenu = mobilePage.getByRole("menu", { name: "Current team" });
  await mobileMenu.waitFor({ timeout: 15_000 });
  await t.screenshot(mobilePage, "mobile-open", { caption: "Mobile 390×844: OrgSwitcher fits inside viewport above sidebar drawer." });

  await assertFullyInViewport(t, mobileMenu, mobileViewport, "mobile OrgSwitcher menu");
  const mobileList = mobileMenu.getByTestId("org-switcher-list");
  const mobileMetrics = await mobileList.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }));
  t.assert.ok(
    mobileMetrics.scrollHeight > mobileMetrics.clientHeight,
    `mobile org list should scroll (scrollHeight=${mobileMetrics.scrollHeight}, clientHeight=${mobileMetrics.clientHeight})`,
  );
  t.assert.ok(
    mobileMetrics.scrollWidth <= mobileMetrics.clientWidth + 1,
    `mobile org list has no horizontal overflow (scrollWidth=${mobileMetrics.scrollWidth}, clientWidth=${mobileMetrics.clientWidth})`,
  );

  const mobileManageLink = mobileMenu.getByRole("menuitem", { name: "Manage account and teams" });
  const manageBox = await assertFullyInViewport(t, mobileManageLink, mobileViewport, "mobile Manage account");
  // Confirm the menu sits above the mobile sidebar Sheet and receives pointer hits.
  const hitInsideMenu = await mobilePage.evaluate(
    ({ x, y }) => {
      const target = document.elementFromPoint(x, y);
      return Boolean(target?.closest('[role="menu"]'));
    },
    { x: manageBox.x + manageBox.width / 2, y: manageBox.y + manageBox.height / 2 },
  );
  t.assert.equal(hitInsideMenu, true, "mobile OrgSwitcher menu receives clicks above mobile sidebar sheet");

  // Scroll back to top of org list and pick Team 01.
  await mobileList.evaluate((el) => { el.scrollTop = 0; });
  await mobileList.getByRole("menuitem", { name: /Team 01/ }).click();
  await mobilePage.getByText(/Switched to Team 01/).first().waitFor({ timeout: 15_000 });
  t.assert.deepEqual(mobilePage.errors, []);
}, { timeout: 180_000 });
