// A focus refresh may finish after another refresh, a team switch, or a navigation.
import { test } from "../harness.mjs";

function teammateStep(page) {
  return page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "Invite your teammates" }) });
}

function focus(page) {
  return page.evaluate(() => window.dispatchEvent(new Event("focus")));
}

async function setupPage(t, admin, teams) {
  const page = await t.page(admin);
  // The sidebar reads the same endpoint. Exercise requests from the setup page only.
  await page.addInitScript((ids) => {
    for (const id of ids) localStorage.setItem(`waka:setup-card-dismissed:${id}`, "1");
  }, teams.map((team) => team.id));
  return page;
}

/** Hold a single response after reading it, leaving subsequent requests free to finish. */
async function holdResponse(page, path) {
  const captured = Promise.withResolvers();
  const gate = Promise.withResolvers();
  await page.route(path, async (route) => {
    const response = { response: await route.fetch() };
    captured.resolve(route.request());
    await gate.promise;
    await route.fulfill(response);
  }, { times: 1 });
  return {
    captured: captured.promise,
    async release() {
      gate.resolve();
      const request = await captured.promise;
      const response = await request.response();
      await response?.finished();
      // Let the page consume the response body and React paint before reading the step.
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    },
  };
}

test("setup: a late snapshot cannot undo a completed invitation", async (t) => {
  const admin = await t.user("Setup admin");
  const team = await t.team(admin, "Setup team");
  const path = `**/api/orgs/${team.id}/setup`;
  const page = await setupPage(t, admin, [team]);
  await page.goto("/setup");
  const step = teammateStep(page);
  await step.getByRole("link", { name: "Invite", exact: true }).waitFor();
  const older = await holdResponse(page, path);
  await focus(page);
  await older.captured;
  try {
    await t.member(admin, team, "Colleague");
    await focus(page);
    await step.getByText("Done", { exact: true }).waitFor();
  } finally {
    await older.release();
  }
  t.assert.equal(await step.getByText("Done", { exact: true }).count(), 1);
  t.assert.equal((await t.api(admin, `/api/orgs/${team.id}/setup`)).teammates, true);
  await t.screenshot(page, "setup-latest", { caption: "The invitation step stays complete after an earlier progress request finishes." });
});

test("setup: a late failure cannot replace the latest error or block retry", async (t) => {
  const admin = await t.user("Setup admin");
  const team = await t.team(admin, "Retry team");
  const page = await setupPage(t, admin, [team]);
  // Only the two synthetic errors are intercepted. Retry goes to the real API.
  await page.addInitScript(path => {
    const original = window.fetch;
    let count = 0;
    window.fetch = async (input, init) => {
      if (input === path) {
        count++;
        if (count === 1) {
          await new Promise(resolve => { window.releaseError = resolve; });
          return Response.json({ error: "request_failed" }, { status: 503 });
        }
        if (count === 2) return Response.json({ error: "not_found" }, { status: 404 });
      }
      return original(input, init);
    };
  }, `/api/orgs/${team.id}/setup`);
  await page.goto("/setup");
  await page.waitForFunction(() => typeof window.releaseError === "function");
  await focus(page);
  const latestError = page.getByRole("alert").filter({ hasText: "It can't be found" });
  await latestError.waitFor();
  await page.evaluate(() => {
    window.releaseError();
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  t.assert.equal(await latestError.count(), 1);
  await latestError.getByRole("button", { name: "Retry" }).click();
  await teammateStep(page).getByRole("link", { name: "Invite", exact: true }).waitFor();
});

test("setup: a departing team's progress cannot overwrite the next team's steps", async (t) => {
  const admin = await t.user("Team admin");
  const next = await t.team(admin, "Second team");
  await t.member(admin, next, "Colleague");
  const first = await t.team(admin, "First team");
  const page = await setupPage(t, admin, [first, next]);
  await page.goto("/setup");
  const step = teammateStep(page);
  await step.getByRole("link", { name: "Invite", exact: true }).waitFor();
  const older = await holdResponse(page, `**/api/orgs/${first.id}/setup`);
  await focus(page);
  await older.captured;
  try {
    await page.getByRole("button", { name: "Current team" }).click();
    await page.getByRole("menuitem", { name: /Second team/ }).click();
    await step.getByText("Done", { exact: true }).waitFor();
  } finally {
    await older.release();
  }
  t.assert.equal(await step.getByText("Done", { exact: true }).count(), 1);

  const departing = await holdResponse(page, `**/api/orgs/${next.id}/setup`);
  await focus(page);
  await departing.captured;
  try {
    await page.getByRole("button", { name: "Finish setup" }).click();
    await page.waitForURL((url) => url.pathname === "/chat");
  } finally {
    await departing.release();
  }
  t.assert.equal(await step.count(), 0);
  t.assert.deepEqual(page.errors, []);
});
