import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { zipFiles } from "../fake-github.mjs";
import { test } from "../harness.mjs";

const same = "amazon-category-report";
const skill = (name, description) => `---\nname: ${name}\ndescription: ${description}\n---\n\n## Steps\n\nReview the inventory.`;

async function seed(t, admin, team, member, web) {
  for (const [name, description] of [[same, "Use our store checklist."], ["weekly-stock", "Count unsold items."]]) {
    const form = new FormData();
    form.append("file", new File([skill(name, description)], name + "/SKILL.md"));
    form.append("file", new File(["## Team data\n\nLook up the local inventory."], name + "/references/aisa-data.md"));
    const res = await fetch(t.base + "/api/orgs/" + team.id + "/skills/import", {
      method: "POST", headers: { origin: t.base, cookie: admin.cookie }, body: form,
    });
    t.assert.equal(res.status, 200, await res.clone().text());
  }
  const off = await t.request("/api/orgs/" + team.id + "/skills/weekly-stock", { method: "PATCH", cookie: admin.cookie, body: { enabled: false } });
  t.assert.equal(off.status, 200);

  const form = new FormData();
  form.append("zip", new Blob([zipFiles([
    { path: ".claude-plugin/plugin.json", data: JSON.stringify({ name: "store-tools", version: "1.0.0" }) },
    { path: "skills/" + same + "/SKILL.md", data: skill(same, "Compare our suppliers.") },
  ])]), "store-tools.zip");
  const send = path => fetch(web.url + "/api/orgs/" + team.id + "/plugins" + path, { method: "POST", body: form, headers: { cookie: admin.cookie } });
  const { plugins: [item] } = await (await send("/preview")).json();
  form.set("directory", item.directory ?? "");
  form.set("fingerprint", item.fingerprint);
  const result = await send("");
  t.assert.equal(result.status, 201);

  const draft = randomUUID();
  await t.query('INSERT INTO skill_submission (id, "organizationId", name, description, "createdByUserId", channel) VALUES ($1,$2,$3,$4,$5,$6)',
    [draft, team.id, "daily-check", "Review the stock.", member.userId, "web"]);
  const zip = zipFiles([{ path: "SKILL.md", data: skill("daily-check", "Review the stock.") }]);
  execFileSync(process.execPath, ["--import", "tsx", "-e", `
    const { LocalDirBlobStore, recordSkillRead } = require("@waka/db");
    const { team, draft, contents, same } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    (async () => {
      const store = new LocalDirBlobStore(process.env.WAKA_LOCAL_BLOB_DIR);
      await store.put(team + "/meta/skill-submissions/" + draft + ".zip", Buffer.from(contents, "base64"));
      await recordSkillRead(store.objects(), team, same, new Date());
    })();
  `], { cwd: new URL("../../../apps/web/", import.meta.url),
    env: { PATH: process.env.PATH, WAKA_LOCAL_BLOB_DIR: t.stack.env.WAKA_LOCAL_BLOB_DIR },
    input: JSON.stringify({ team: team.id, draft, contents: zip.toString("base64"), same }) });
  return { draft, plugin: (await result.json()).plugin.id };
}

test("skills preview: browse each source and open a matching file, a draft or a plugin", async t => {
  const admin = await t.user("Dana"), team = await t.team(admin, "North shop"), member = await t.member(admin, team, "Alex");
  const web = await t.stack.startWeb("skill-list", { WAKA_FLAG_PLUGIN_PREVIEW: team.id, WAKA_FLAG_SKILL_SUBMISSIONS: team.id });
  try {
    const { draft, plugin } = await seed(t, admin, team, member, web);
    const home = web.url + "/skills";
    const page = await t.page(admin);
    await page.goto(home);
    const teamGroup = page.getByRole("region", { name: "Team skills" });
    const provided = page.getByRole("region", { name: "Built in" });
    const fromPlugin = page.getByRole("region", { name: "From plugins" });
    await teamGroup.getByRole("link", { name: /Weekly stock.*Off/ }).waitFor({ timeout: 60_000 });
    await teamGroup.getByText("Reads 1", { exact: true }).waitFor();
    await provided.getByText("Team active", { exact: true }).waitFor();
    await fromPlugin.getByText("store-tools", { exact: true }).waitFor();
    t.assert.equal(await page.getByText(/Reads \d+/).count(), 1);
    t.assert.equal(await page.getByRole("tree").count(), 0);
    t.assert.equal(await page.getByRole("searchbox").count(), 1);
    t.assert.ok(await page.getByRole("main").getByRole("searchbox").isVisible());
    const pending = page.getByRole("link", { name: /Daily check/ });
    await pending.waitFor();
    await t.screenshot(page, "skills", { fullPage: false, caption: "Review a draft, open an inactive skill or see which version the team uses. Reads belong to the team entry alone." });
    await pending.click();
    await page.waitForURL(home + "/daily-check?submission=" + draft);
    await page.getByRole("button", { name: "Publish", exact: true }).waitFor();
    await page.goto(home);
    await teamGroup.getByText("Reads 1", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Add skill" }).click();
    const teach = page.getByRole("menuitem", { name: /Teach Setall in chat/ });
    t.assert.match(await teach.getAttribute("href"), /^\/chat\?prompt=.+/);
    await t.screenshot(page, "add", { fullPage: false, caption: "An administrator can teach in chat or open the existing upload preview." });
    await page.getByRole("menuitem", { name: /Upload skill/ }).click();
    await page.getByRole("dialog").getByText("Upload a team skill").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });

    const search = page.getByRole("searchbox", { name: "Search skills or files" });
    const path = "references/aisa-data.md";
    const managedMatch = provided.getByRole("link", { name: path, exact: true });
    const teamMatch = teamGroup.getByRole("listitem").filter({ hasText: "Use our store checklist." }).getByRole("link", { name: path, exact: true });
    await search.fill("AISA-data.md");
    await teamMatch.waitFor();
    t.assert.equal(await teamGroup.getByRole("link", { name: path, exact: true }).count(), 2);
    await managedMatch.waitFor();
    await t.screenshot(page, "files", { fullPage: false, caption: "The same path appears under two sources. The built-in file remains readable when a team copy takes priority." });
    await teamMatch.click();
    await page.waitForURL(home + "/" + same + "?file=" + encodeURIComponent(path));
    await page.getByRole("heading", { name: "Team data" }).waitFor();
    await page.goto(home + "/" + same);
    await page.getByText("A team skill has the same name. Setall uses the team version.").waitFor();
    await page.getByText("Use our store checklist.", { exact: true }).waitFor();
    t.assert.equal(await page.getByRole("tree").count(), 0);
    const trial = page.getByRole("link", { name: "Try in chat" });
    t.assert.equal(new URL(await trial.getAttribute("href"), home).searchParams.get("prompt"), "/" + same + " ");
    await page.goto(home);
    await provided.getByText("Team active", { exact: true }).waitFor();
    await search.fill("aisa-data.md");
    await managedMatch.click({ timeout: 12_000 });
    await page.waitForURL(home + "/" + same + "?source=managed&file=" + encodeURIComponent(path));
    await page.getByRole("heading", { name: /AIsa Data Collection Runbook/ }).waitFor();

    const phone = await t.page(member, { viewport: { width: 390, height: 844 } });
    await phone.goto(home);
    const select = phone.getByRole("combobox", { name: "Show" });
    await phone.getByText("store-tools", { exact: true }).waitFor();
    await select.selectOption("plugins");
    const pluginLink = phone.getByRole("link", { name: /store-tools/ });
    await pluginLink.waitFor();
    t.assert.equal(await phone.getByText("Team active").count(), 0);
    await t.screenshot(phone, "plugin-filter", { caption: "A member narrows the list to installed plugins and opens a skill from its plugin." });
    await pluginLink.click();
    await phone.waitForURL(web.url + "/skills/" + same + "?source=plugin&installation=" + plugin);
    await phone.getByRole("link", { name: "store-tools", exact: true }).click();
    await phone.waitForURL(web.url + "/connector?plugin=" + plugin);
    await phone.getByRole("heading", { name: "store-tools" }).waitFor();
    await phone.goto(home);
    await phone.getByText("Team active", { exact: true }).waitFor();
    t.assert.equal(await phone.getByRole("button", { name: "Add skill" }).count(), 0);
    t.assert.equal(await phone.getByText(/Reads \d+|Waiting to publish/).count(), 0);
    t.assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await t.screenshot(phone, "member", { fullPage: false, caption: "Members have their own preferences, without team review actions or counters." });
    await phone.getByRole("link", { name: "My preferences" }).click();
    await phone.getByRole("heading", { name: "My preferences", level: 1 }).waitFor();
    await phone.getByRole("link", { name: "Back to skills" }).click();
    await phone.waitForURL(home);
    await phone.getByText("Team active", { exact: true }).waitFor();
    await phone.getByText("store-tools", { exact: true }).waitFor();
    t.assert.deepEqual(page.errors, []);
    t.assert.deepEqual(phone.errors, []);
  } finally { await web.stop(); }
}, { timeout: 240_000 });

test("skills: without the preview the sidebar stays in place while the team loads", async t => {
  const admin = await t.user("Kim");
  await t.team(admin, "Studio");
  for (const [width, appearance] of [[1440, undefined], [900, "sidebar=wide"], [1440, "sidebar=wide"]]) {
    const page = await t.page(admin, { viewport: { width, height: 900 }, appearance });
    const resume = Promise.withResolvers();
    const context = url => url.pathname === "/api/me/context";
    const request = page.waitForRequest(req => context(new URL(req.url())));
    await page.route(context, async route => {
      await resume.promise;
      await route.continue();
    });
    const layout = width + (appearance ? "-wide" : "-regular");
    const sidebar = page.getByRole("complementary", { name: "Skills", exact: true });
    const search = sidebar.getByRole("searchbox", { name: "Search skills or files" });
    const position = () => sidebar.evaluate(el => [el.getBoundingClientRect().x, el.offsetWidth]);
    let before;
    try {
      await page.goto("/skills", { waitUntil: "domcontentloaded" });
      await request;
      await search.waitFor({ timeout: 10_000 });
      if (width === 1440 && appearance) await sidebar.getByRole("button", { name: "Skills", exact: true }).waitFor();
      // Below 1024px the wide navigation animates down to the 88px rail independently of the team.
      if (width === 900) await t.waitFor(async () => (await position())[0] === 88, { message: "the compact rail has settled" });
      before = await position();
      t.assert.ok(before[1] > 0, layout);
      await t.screenshot(page, layout + "-pending", { fullPage: false, caption: "The skill list and search are already in place before the team responds." });
    } finally { resume.resolve(); }
    await page.getByRole("tree", { name: "Provided by Setall" }).waitFor();
    await page.getByRole("heading", { name: "Influencer Discovery & Outreach" }).waitFor();
    t.assert.deepEqual(await position(), before, layout);
    t.assert.ok(await search.isVisible(), layout);
    t.assert.deepEqual(page.errors, []);
    await t.screenshot(page, layout + "-loaded", { fullPage: false, caption: "The skill list fills in without moving the sidebar." });
    await page.close();
  }
}, { timeout: 150_000 });
