import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { visitorPage } from "../analytics-page.mjs";
import { zipFiles } from "../fake-github.mjs";
import { test } from "../harness.mjs";

const name = "launch-checklist";
const skill = text => `---\nname: ${name}\ndescription: Review a new listing before launch.\n---\n\n## Before launch\n\n${text}\n`;

async function publish(t, admin, team) {
  const form = new FormData();
  form.append("file", new File([skill("Check the published product photos.")], name + "/SKILL.md"));
  const result = await fetch(t.base + "/api/orgs/" + team.id + "/skills/import", {
    method: "POST", headers: { origin: t.base, cookie: admin.cookie }, body: form,
  });
  t.assert.equal(result.status, 200, await result.clone().text());
}

async function submit(t, team, member, text) {
  const id = randomUUID();
  await t.query('INSERT INTO skill_submission (id, "organizationId", name, description, "createdByUserId", channel) VALUES ($1,$2,$3,$4,$5,$6)',
    [id, team.id, name, "Review a new listing before launch.", member.userId, "web"]);
  const zip = zipFiles([{ path: "SKILL.md", data: skill(text) }, { path: "notes/checks.md", data: "Confirm the labels. " + text }]);
  execFileSync(process.execPath, ["--import", "tsx", "-e", `
    const { LocalDirBlobStore } = require("@waka/db");
    const { key, contents } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    new LocalDirBlobStore(process.env.WAKA_LOCAL_BLOB_DIR).put(key, Buffer.from(contents, "base64"));
  `], { cwd: new URL("../../../apps/web/", import.meta.url),
    env: { PATH: process.env.PATH, WAKA_LOCAL_BLOB_DIR: t.stack.env.WAKA_LOCAL_BLOB_DIR },
    input: JSON.stringify({ key: team.id + "/meta/skill-submissions/" + id + ".zip", contents: zip.toString("base64") }) });
  return id;
}

async function checkFreshDetail(t, page, team, home, published, text) {
  // Keep the fresh detail in flight. The previous version must not flash back on screen.
  const release = Promise.withResolvers();
  let requested = false;
  await page.route(url => url.pathname === "/api/orgs/" + team.id + "/skills/" + name, async route => {
    requested = true;
    await release.promise;
    await route.continue();
  });
  try {
    await published.click();
    await t.waitFor(() => requested, { message: "fresh team skill request" });
    await page.waitForURL(home + "/" + name);
    t.assert.doesNotMatch(await page.locator("main").innerText(), /published product photos/);
  } finally { release.resolve(); }
  await page.getByText(text, { exact: true }).waitFor();
  t.assert.doesNotMatch(await page.locator("main").innerText(), /published product photos/);
}

test("skills: a member reads their pending copy separately from the published skill", async t => {
  const admin = await t.user("Dana");
  const team = await t.team(admin, "North shop");
  const member = await t.member(admin, team, "Alex");
  const other = await t.member(admin, team, "Lin");
  const web = await t.stack.startWeb("drafts", { WAKA_FLAG_PLUGIN_PREVIEW: team.id, WAKA_FLAG_SKILL_SUBMISSIONS: team.id });
  try {
    await publish(t, admin, team);
    const id = await submit(t, team, member, "Check the new package sizes.");
    await submit(t, team, other, "Compare shipping options.");
    const home = web.url + "/skills";
    const page = await visitorPage(t, member);
    const mine = page.getByRole("region", { name: "Your submissions" });
    const openDraft = mine.getByRole("button", { name: "View draft" });
    const dialog = page.getByRole("dialog");
    const list = page.waitForResponse(response => response.url().endsWith("/skill-submissions/mine"), { timeout: 60_000 });
    await page.goto(home);
    const { submissions } = await (await list).json();
    t.assert.deepEqual(submissions.map(item => item.id), [id]);
    t.assert.deepEqual(Object.keys(submissions[0]).sort(), ["id", "name", "submittedAt"]);
    await openDraft.waitFor();
    const published = page.getByRole("link", { name: /Launch checklist/i });
    await published.waitFor();
    await mine.getByText(/Your update/).waitFor();
    await page.locator('main [data-slot="skeleton"]').first().waitFor({ state: "hidden" });
    t.assert.equal(await mine.getByRole("listitem").count(), 1);
    await t.screenshot(page, "two-versions", { fullPage: false, caption: "Alex can open a submitted update or the team’s published checklist. Lin’s submission stays private." });
    const clicks = () => t.posthog.events.filter(e => e.event === "waka_catalog_item_opened" &&
      e.properties.org_id === team.id && e.properties.entry_point === "skill_draft");
    await openDraft.click();
    await dialog.locator("pre").first().waitFor();
    t.assert.match(await dialog.innerText(), /Check the new package sizes/);
    t.assert.doesNotMatch(await dialog.innerText(), /shipping options|published product photos/);
    t.assert.equal(await dialog.getByRole("button", { name: /Publish|Return|Download/ }).count(), 0);
    await dialog.getByRole("button", { name: /checks.md/ }).click();
    await dialog.locator("pre").nth(1).waitFor();
    t.assert.match(await dialog.innerText(), /Confirm the labels/);
    await t.screenshot(page, "frozen-copy", { fullPage: false, caption: "The submitted instructions and notes open read-only. There are no review controls." });
    await t.waitFor(() => clicks().length === 1, { message: "opening the draft" });
    await page.keyboard.press("Escape");
    await published.click();
    await page.getByRole("heading", { name: "Before launch" }).waitFor();
    t.assert.match(await page.locator("main").innerText(), /published product photos/);
    t.assert.doesNotMatch(await page.locator("main").innerText(), /new package sizes/);
    await t.screenshot(page, "published", { fullPage: false, caption: "The team link still opens the published instructions." });

    // Let an old response arrive after the author has submitted a different version.
    await page.goBack();
    await page.waitForURL(home);
    await openDraft.waitFor();
    const ready = Promise.withResolvers(), resume = Promise.withResolvers();
    let replacement;
    await page.route(url => url.pathname.endsWith("/skill-submissions/mine") && url.searchParams.get("id") === id, async route => {
      const response = await route.fetch();
      ready.resolve(response.status());
      await resume.promise;
      await route.fulfill({ response });
    });
    try {
      await openDraft.click();
      t.assert.equal(await ready.promise, 200);
      await t.query("UPDATE skill_submission SET status = 'replaced' WHERE id = $1", [id]);
      replacement = await submit(t, team, member, "Check the replacement checklist.");
    } finally { resume.resolve(); }
    await dialog.getByText(/no longer pending/).waitFor();
    t.assert.equal(await dialog.locator("pre").count(), 0);
    await t.screenshot(page, "replaced", { fullPage: false, caption: "A replacement arrived while the old draft was opening. The page withholds the old text." });
    await page.keyboard.press("Escape");
    await openDraft.click();
    await dialog.locator("pre").first().waitFor();
    t.assert.match(await dialog.innerText(), /replacement checklist/);
    t.assert.doesNotMatch(await dialog.innerText(), /new package sizes/);
    await t.waitFor(() => clicks().length === 3, { message: "one click per open, including reopening after replacement" });
    t.assert.ok(clicks().every(e => e.properties.catalog === "skills" && e.properties.rank_band === "first"));
    t.assert.ok(!JSON.stringify(clicks()).includes(id));
    t.assert.doesNotMatch(JSON.stringify(clicks()), /launch-checklist|checks.md|package sizes|shipping options/i);

    // The administrator publishes in another window while the author is still reading.
    const reviewer = await t.page(admin);
    await reviewer.goto(home + "/" + name + "?submission=" + replacement);
    const publishDraft = reviewer.getByRole("button", { name: "Replace and publish" });
    await publishDraft.waitFor();
    await t.screenshot(reviewer, "review", { fullPage: false, caption: "Only the administrator gets the comparison and the option to replace the published checklist." });
    const decision = reviewer.waitForResponse(r => r.url().endsWith("/eve/v1/skill-review"));
    await publishDraft.click();
    t.assert.equal((await decision).status(), 200);
    await page.bringToFront();
    await dialog.getByText(/no longer pending/).waitFor({ timeout: 15_000 });
    t.assert.equal(await dialog.locator("pre").count(), 0);
    await page.keyboard.press("Escape");
    await mine.waitFor({ state: "detached" });
    await checkFreshDetail(t, page, team, home, published, "Check the replacement checklist.");
    await t.screenshot(page, "latest", { fullPage: false, caption: "Reopening the team skill without reloading the page shows the newly published steps." });
    t.assert.deepEqual(reviewer.errors, []);
    await reviewer.close();
    t.assert.deepEqual(page.errors, []);
    await page.close();
  } finally { await web.stop(); }
}, { timeout: 240_000 });

for (const update of [false, true]) {
  const scenario = update ? "after the member closed the draft" : "without ever opening the draft";
  test("skills: publishing " + scenario + " refreshes the team copy on focus", async t => {
    const admin = await t.user("Dana");
    const team = await t.team(admin, "Market shop");
    const member = await t.member(admin, team, "Alex");
    const web = await t.stack.startWeb(update ? "after-close" : "unopened", {
      WAKA_FLAG_PLUGIN_PREVIEW: team.id, WAKA_FLAG_SKILL_SUBMISSIONS: team.id,
    });
    try {
      if (update) await publish(t, admin, team);
      const text = update ? "Check the new labels." : "Check the first shipment.";
      const id = await submit(t, team, member, text);
      const page = await t.page(member);
      const home = web.url + "/skills";
      const mine = page.getByRole("button", { name: "View draft" });
      const published = page.getByRole("link", { name: /Launch checklist/i });
      await page.goto(home);
      await mine.waitFor();
      if (update) {
        await published.click();
        await page.getByText("Check the published product photos.", { exact: true }).waitFor();
        await page.goBack();
        await mine.click();
        const dialog = page.getByRole("dialog");
        await dialog.locator("pre").first().waitFor();
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
      } else {
        t.assert.equal(await published.count(), 0);
      }

      const detail = await t.api(admin, "/api/orgs/" + team.id + "/skill-submissions/" + id);
      const result = await t.api(admin, "/eve/v1/skill-review", {
        method: "POST", body: { id, action: "publish", revision: detail.content.revision },
      });
      t.assert.equal(result.submission.status, "published");
      const resume = Promise.withResolvers();
      let listRequests = 0;
      await page.route(url => url.pathname === "/api/orgs/" + team.id + "/skills", async route => {
        listRequests++;
        await resume.promise;
        await route.continue();
      });
      try {
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        await mine.waitFor({ state: "detached", timeout: 10_000 });
        await t.waitFor(() => listRequests > 0, { message: "refresh the team list", timeout: 7_000 });
      } finally { resume.resolve(); }
      await published.waitFor({ timeout: 7_000 });
      t.assert.equal(listRequests, 1);
      await t.screenshot(page, update ? "closed" : "unopened", { fullPage: false, caption: update
        ? "Alex closed the draft before publication. On return, only the team copy remains."
        : "Alex never opened the draft. The first published copy still appears when the window regains focus." });
      await checkFreshDetail(t, page, team, home, published, text);
      t.assert.deepEqual(page.errors, []);
      await page.close();
    } finally { await web.stop(); }
  }, { timeout: 150_000 });
}

test("skills: returning after the submissions response arrived on another page clears the old team copy", async t => {
  const admin = await t.user("Dana"), team = await t.team(admin, "Market shop");
  const member = await t.member(admin, team, "Alex");
  const web = await t.stack.startWeb("draft-return", {
    WAKA_FLAG_PLUGIN_PREVIEW: team.id, WAKA_FLAG_SKILL_SUBMISSIONS: team.id,
  });
  try {
    await publish(t, admin, team);
    const text = "Confirm the delivery date.";
    const id = await submit(t, team, member, text);
    const page = await t.page(member);
    const home = web.url + "/skills";
    const mine = page.getByRole("button", { name: "View draft" });
    const published = page.getByRole("link", { name: /Launch checklist/i });
    await page.goto(home);
    await mine.waitFor();
    await published.click();
    await page.getByText("Check the published product photos.", { exact: true }).waitFor();
    const path = "/api/orgs/" + team.id + "/skill-submissions/mine";
    // The cached row may appear before the first refresh. Finish that read before publishing.
    const initial = page.waitForResponse(response => new URL(response.url()).pathname === path);
    await page.goBack();
    const before = await initial;
    t.assert.equal((await before.json()).submissions[0].id, id);
    await mine.waitFor();
    const detail = await t.api(admin, "/api/orgs/" + team.id + "/skill-submissions/" + id);
    const result = await t.api(admin, "/eve/v1/skill-review", {
      method: "POST", body: { id, action: "publish", revision: detail.content.revision },
    });
    t.assert.equal(result.submission.status, "published");

    // Finish the request while the list is unmounted, then come back through the same workbench.
    const release = Promise.withResolvers();
    let started = false;
    await page.route(url => url.pathname === path && !url.search, async route => {
      const response = await route.fetch();
      started = true;
      await release.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    const pending = page.waitForResponse(response => new URL(response.url()).pathname === path);
    try {
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await t.waitFor(() => started, { message: "submissions refresh" });
      await page.getByRole("link", { name: "My preferences" }).click();
      await page.getByRole("heading", { name: "My preferences", level: 1 }).waitFor();
    } finally { release.resolve(); }
    const response = await pending;
    t.assert.equal(response.status(), 200);
    await response.finished();
    await page.getByRole("link", { name: "Back to skills" }).click();
    await published.waitFor();
    await mine.waitFor({ state: "detached" });
    await checkFreshDetail(t, page, team, home, published, text);
    await t.screenshot(page, "returned", { fullPage: false, caption: "Alex returns from preferences and opens the published checklist. The previous text stays hidden while the new version loads." });
    t.assert.deepEqual(page.errors, []);
    await page.close();
  } finally { await web.stop(); }
}, { timeout: 150_000 });
