// Browser smoke: a new visitor signs in with an emailed code, names a team and lands in Waka without page errors.
import { test } from "../harness.mjs";

test("web: a new visitor signs in with an emailed code and lands in Setall", async (t) => {
  const page = await t.page(null);
  await page.goto("/login");
  await page.getByText("Continue to Setall").first().waitFor({ timeout: 60_000 });
  const email = await t.signInInBrowser(page);
  t.assert.ok(!new URL(page.url()).pathname.startsWith("/login"), `left /login for ${page.url()}`);
  const [user] = await t.query(`select id from "user" where email = $1`, [email]);
  t.assert.ok(user, "account created on first sign-in");
  await t.createTeamInBrowser(page, "Smoke Team");
  await page.getByRole("heading", { level: 1, name: "Get Setall working for your team" }).waitFor({ timeout: 60_000 });
  await t.screenshot(page, "after-sign-in");
  t.assert.deepEqual(page.errors.filter((e) => !/\/api\/me\/context/.test(e)), []);
}, { timeout: 150_000 });

test("workbench: tasks and channels are read only on the pages that show them", async (t) => {
  const ada = await t.user("Ada");
  const team = await t.team(ada, "Ada Team");
  const page = await t.page(ada);
  const reads = [];
  const data = new RegExp(`/api/orgs/${team.id}/(reminders|channels)$`);
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (data.test(path)) reads.push(path.split("/").pop());
  });
  async function openWorkbench(path, heading) {
    await page.goto(path);
    await page.getByRole("heading", { level: 1, name: heading }).waitFor({ timeout: 60_000 });
    t.assert.equal(page.url(), t.base + path);
  }
  await openWorkbench("/pages", "Docs");
  await openWorkbench("/members", "Members");
  await page.waitForTimeout(1_000);
  t.assert.deepEqual(reads, [], "Docs and Members read neither tasks nor channels");
  // Skill cards show launch links for connected chat apps.
  await openWorkbench("/skills", "Skills");
  await t.waitFor(() => reads.includes("channels"), { message: "Skills reads connected chat apps" });
  t.assert.ok(!reads.includes("reminders"), "Skills does not read tasks");
  reads.length = 0;
  await page.goto("/reminders");
  await t.waitFor(() => reads.includes("reminders") && reads.includes("channels"), { message: "Scheduled tasks reads both" });
  t.assert.deepEqual(page.errors.filter((e) => !/\/api\/me\/context/.test(e)), []);
}, { timeout: 150_000 });

test("sign-in: the consent sentence names and links only the legal pages the deployment sets", async (t) => {
  const consent = /By continuing, you agree/;
  // The shared stack takes the legal URLs from the root .env; without them the sentence is gone.
  if (!t.stack.env.WAKA_TERMS_URL && !t.stack.env.WAKA_PRIVACY_URL) {
    const unset = await t.page(null);
    await unset.goto("/login");
    await unset.getByLabel("Work email").waitFor({ timeout: 60_000 });
    t.assert.equal(await unset.getByText(consent).count(), 0);
    await t.screenshot(unset, "legal-unset", { caption: "没配 WAKA_TERMS_URL / WAKA_PRIVACY_URL：登录表单下不再显示「继续即表示同意服务条款和隐私政策」（以前总显示，也没有链接）。" });
  }

  const terms = "http://localhost/terms";
  const privacy = "http://localhost/privacy";
  const web = await t.stack.startWeb("web-legal", { WAKA_TERMS_URL: terms, WAKA_PRIVACY_URL: privacy });
  try {
    const page = await t.page(null);
    await page.goto(web.url + "/login");
    await page.getByText(consent).waitFor({ timeout: 120_000 });
    t.assert.equal(await page.getByRole("link", { name: "Terms of Service" }).getAttribute("href"), terms);
    t.assert.equal(await page.getByRole("link", { name: "Privacy Policy" }).getAttribute("href"), privacy);
    await t.screenshot(page, "legal-set", { caption: "配了两个地址：这句话出现，「Terms of Service」和「Privacy Policy」是指向配置地址的链接。" });

    const zh = await t.page(null, { locale: "zh" });
    await zh.goto(web.url + "/login");
    await zh.getByText("继续即表示同意").waitFor({ timeout: 60_000 });
    t.assert.equal(await zh.getByRole("link", { name: "服务条款" }).getAttribute("href"), terms);
    t.assert.equal(await zh.getByRole("link", { name: "隐私政策" }).getAttribute("href"), privacy);
    await t.screenshot(zh, "legal-set-zh", { caption: "中文：「继续即表示同意服务条款和隐私政策」，「服务条款」「隐私政策」都是链接。" });
    t.assert.deepEqual([...page.errors, ...zh.errors], []);
  } finally {
    await web.stop();
  }
}, { timeout: 300_000 });
