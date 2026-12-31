import { readFile } from "node:fs/promises";
import { test } from "../harness.mjs";
import { zipFiles } from "../fake-github.mjs";

const report = "amazon-category-report";
/** Its name in the list. */
const reportTitle = "Amazon Category First-Batch Report";
const external = "sales-brief";
const commit = "f12e9b1d7f762cd0ab9ec07cd933a5b8ca9f437a";

function manifest(name, title, frontmatter = "") {
  return `---\nname: ${name}\ndescription: Prepare a concise sales brief.\n${frontmatter}---\n\n## ${title}\n\nSummarize this week's sales.\n`;
}

test("skills: preview a repository, replace one team skill and preserve its switch", async (t) => {
  const admin = await t.user("Sales Admin");
  const team = await t.team(admin, "Sales Operations");
  const page = await t.page(admin);
  const zip = zipFiles([
    { path: "SKILL.md", data: manifest(external, "First version") },
    { path: "old.txt", data: "Obsolete instructions" },
    { path: "scripts/check.py", data: "print('<script>text only</script>')\n" },
  ]);
  await page.goto("/skills");
  const upload = page.getByRole("button", { name: "Upload skill", exact: true }).first();
  await upload.click({ timeout: 60_000 });
  let dialog = page.getByRole("dialog");
  await dialog.getByTestId("skill-zip-input").setInputFiles({ name: "sales-brief.zip", mimeType: "application/zip", buffer: zip });
  await dialog.getByRole("button", { name: /scripts\/check.py/ }).click();
  await dialog.getByText("print('<script>text only</script>')").waitFor();
  await dialog.getByRole("button", { name: /^SKILL\.md/ }).click();
  await dialog.getByText("name: sales-brief").waitFor();
  t.assert.equal(await dialog.locator("script").count(), 0);
  await t.screenshot(page, "zip-source-preview", { caption: "Read the instruction header and marked script as source before importing." });
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  t.assert.deepEqual((await t.api(admin, `/api/orgs/${team.id}/skills`)).skills, []);
  await upload.click();
  dialog = page.getByRole("dialog");
  await dialog.getByTestId("skill-zip-input").setInputFiles({ name: "sales-brief.zip", mimeType: "application/zip", buffer: zip });
  await dialog.getByRole("button", { name: "Upload skill" }).click();
  await page.getByRole("heading", { name: "First version" }).waitFor();
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Turn off" }).click();
  await page.getByText("This skill is off. Setall won't use it.").waitFor();

  const repo = "sales-ops/playbooks";
  const files = {
    "sales/SKILL.md": manifest(external, "Updated procedure", "model: example-model\nmetadata:\n  waka-connectors: shopify gmail\n"),
    "sales/jobs/total.py": "print('Weekly sales')\n",
    "support/SKILL.md": manifest("support-brief", "Support procedure"),
  };
  t.github.revision(repo, "HEAD", commit, files);
  await upload.click();
  dialog = page.getByRole("dialog");
  const input = dialog.getByRole("textbox", { name: "Public GitHub repository or directory URL" });
  await input.fill("https://example.test/playbooks");
  await dialog.getByRole("button", { name: "Preview repository" }).click();
  await dialog.getByRole("alert").waitFor();
  await t.screenshot(page, "repository-error", { fullPage: false, caption: "非 GitHub 链接显示错误，可在原弹窗中更正。" });
  await input.fill("https://github.com/" + repo);
  await t.screenshot(page, "repository-url", { fullPage: false, caption: "管理员输入公开 GitHub 仓库链接，同一弹窗也可以上传 ZIP 或文件夹。" });
  await dialog.getByRole("button", { name: "Preview repository" }).click();
  await dialog.getByRole("button", { name: "sales", exact: true }).waitFor();
  await t.screenshot(page, "choose-directory", { fullPage: false, caption: "仓库里有两个技能，管理员选择要导入的 sales 目录。" });
  await dialog.getByRole("button", { name: "sales", exact: true }).click();
  await dialog.getByText("Git commit " + commit).waitFor();
  await dialog.getByRole("button", { name: /jobs\/total.py.*Script/ }).click();
  await dialog.getByText("print('Weekly sales')").waitFor();
  await dialog.getByText("Ignored fields: model").waitFor();
  await dialog.getByText("Required connectors: shopify, gmail").waitFor();
  await dialog.getByText(/You cannot undo this/).waitFor();
  await t.screenshot(page, "replacement-preview", { fullPage: false, caption: "替换前列出提交号、脚本路径、忽略字段、连接器依赖，并提醒全部文件将被替换且无法撤销。" });
  t.github.revision(repo, "HEAD", "a".repeat(40), { "sales/SKILL.md": manifest(external, "Later revision") });
  await dialog.getByRole("button", { name: "Confirm replacement" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("heading", { name: "Updated procedure" }).waitFor();
  await page.getByText("This skill is off. Setall won't use it.").waitFor();
  await page.getByRole("list", { name: "Accounts for this skill" }).getByText("shopify", { exact: true }).waitFor();
  await page.getByRole("list", { name: "Accounts for this skill" }).getByText("gmail", { exact: true }).waitFor();
  const list = await t.api(admin, `/api/orgs/${team.id}/skills`);
  const saved = list.skills.find((skill) => skill.name === external);
  t.assert.equal(saved.enabled, false);
  t.assert.deepEqual(saved.paths, ["SKILL.md", "jobs/total.py"]);
  await t.screenshot(page, "pinned-team-skill", { fullPage: false, caption: "导入预览时的版本已写入，旧文件已移除，团队原来的关闭状态得到保留。" });

  await t.api(admin, "/api/auth/update-user", { method: "POST", body: { locale: "zh" } });
  const mobile = await t.page(admin, { locale: "zh", viewport: { width: 390, height: 844 } });
  await mobile.goto("/skills/" + external);
  await mobile.getByRole("heading", { name: "Updated procedure" }).waitFor();
  const required = mobile.getByRole("list", { name: "此技能用到的账号" });
  await required.getByText("shopify", { exact: true }).waitFor();
  await required.getByText("gmail", { exact: true }).waitFor();
  await t.screenshot(mobile, "mobile-team-skill", { fullPage: false, caption: "中文手机视图显示已关闭状态和技能声明的连接器。" });
  await mobile.goto("/skills");
  await mobile.getByRole("button", { name: "上传技能", exact: true }).last().click();
  const mobileDialog = mobile.getByRole("dialog");
  const withScripts = zipFiles([
    { path: "SKILL.md", data: files["sales/SKILL.md"] },
    { path: "jobs/total.py", data: files["sales/jobs/total.py"] },
  ]);
  await mobileDialog.getByTestId("skill-zip-input").setInputFiles({ name: "replacement.zip", mimeType: "application/zip", buffer: withScripts });
  await mobileDialog.getByRole("button", { name: /jobs\/total.py.*脚本/ }).click();
  await mobileDialog.getByText("print('Weekly sales')").waitFor();
  await mobileDialog.getByRole("button", { name: "确认替换" }).waitFor();
  await t.screenshot(mobile, "mobile-zip-replacement", { fullPage: false, caption: "中文手机视图的本地 ZIP 导入同样显示脚本和不可撤销的覆盖提示。" });
  t.assert.deepEqual(page.errors, []);
  t.assert.deepEqual(mobile.errors, []);
}, { timeout: 240_000 });

test("skills: browse a managed skill, export, switch and copy it; resolve a team name collision", async (t) => {
  const admin = await t.user("Catalog Admin");
  const team = await t.team(admin, "Catalog Team");
  const member = await t.member(admin, team, "Catalog Member");
  const page = await t.page(admin);
  await page.goto("/skills");
  const managed = page.getByRole("tree", { name: "Provided by Setall" });
  await managed.getByRole("treeitem", { name: reportTitle, exact: true }).click({ timeout: 60_000 });
  await page.locator("article").waitFor();
  await page.getByRole("button", { name: "Copy as team skill" }).waitFor();
  t.assert.equal(await page.getByRole("button", { name: "Edit", exact: true }).count(), 0);
  await t.screenshot(page, "managed-detail", { fullPage: false, caption: "Setall 提供的技能独立分组，管理员可以下载、开关或复制。" });
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download .zip" }).click();
  const file = await download;
  t.assert.equal(file.suggestedFilename(), report + ".zip");
  t.assert.equal((await readFile(await file.path())).readUInt32LE(), 0x04034b50);
  await managed.getByRole("treeitem", { name: "references/aisa-data.md" }).click();
  await page.locator("article h1, article h2").first().waitFor();
  await page.getByRole("button", { name: "Turn off" }).click();
  await page.getByRole("button", { name: "Turn on" }).waitFor();
  await t.screenshot(page, "managed-off", { fullPage: false, caption: "关闭官方技能后仍然可以阅读参考文件、导出或重新开启。" });
  await page.getByRole("button", { name: "Turn on" }).click();
  await page.getByRole("button", { name: "Turn off" }).waitFor();
  await page.getByRole("button", { name: "Copy as team skill" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "New skill name" }).fill("catalog-review");
  await t.screenshot(page, "copy-dialog", { fullPage: false, caption: "管理员为独立维护的团队副本命名。" });
  await dialog.getByRole("button", { name: "Copy as team skill" }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).waitFor();
  await page.getByRole("tree", { name: "Team skills" }).getByRole("treeitem", { name: "Catalog review", exact: true }).waitFor();

  const archive = zipFiles([{ path: "SKILL.md", data: manifest(report, "Team procedure") }]);
  await page.getByRole("button", { name: "Upload skill" }).click();
  await page.getByTestId("skill-zip-input").setInputFiles({ name: "custom.zip", mimeType: "application/zip", buffer: archive });
  await page.getByRole("dialog").getByRole("button", { name: "Upload skill" }).click();
  await page.getByRole("heading", { name: "Team procedure" }).waitFor();
  const collision = page.getByText("A team skill has the same name. Setall uses the team version.");
  await collision.waitFor();
  await t.screenshot(page, "team-priority", { fullPage: false, caption: "团队中已有启用的同名技能时，页面标明当前使用团队版本。" });
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Turn off" }).click();
  await collision.waitFor({ state: "detached" });
  await managed.getByRole("treeitem", { name: reportTitle, exact: true }).click();
  await page.getByRole("button", { name: "Copy as team skill" }).waitFor();
  t.assert.equal(await collision.count(), 0);

  await t.api(member, "/api/auth/update-user", { method: "POST", body: { locale: "zh" } });
  const mobile = await t.page(member, { locale: "zh", viewport: { width: 390, height: 844 } });
  await mobile.goto("/skills/" + report + "?source=managed");
  await mobile.getByRole("link", { name: "下载 .zip" }).waitFor({ timeout: 60_000 });
  await mobile.locator("article").waitFor();
  t.assert.equal(await mobile.getByRole("button", { name: "复制为团队技能" }).count(), 0);
  await t.screenshot(mobile, "managed-member-mobile", { fullPage: false, caption: "普通成员在中文手机视图可阅读和下载官方技能。" });
  t.assert.deepEqual(page.errors, []);
  t.assert.deepEqual(mobile.errors, []);
}, { timeout: 300_000 });

test("skills: only admins can install and manage a previewed plugin in an opted-in team", async (t) => {
  const admin = await t.user("Inventory Admin");
  const team = await t.team(admin, "Inventory");
  const member = await t.member(admin, team, "Inventory Member");
  const zip = zipFiles([
    { path: ".claude-plugin/plugin.json", data: JSON.stringify({ name: "shop" }) },
    { path: "skills/stock/SKILL.md", data: manifest("stock", "Get stock") },
  ]);
  const web = await t.stack.startWeb("web-skills", { WAKA_FLAG_PLUGIN_PREVIEW: team.id });
  try {
    const url = web.url + "/api/orgs/" + team.id + "/plugins";
    const request = (user, method, body, suffix = "") => fetch(url + suffix, {
      method, headers: { cookie: user.cookie, origin: web.url }, body,
    });
    const list = async () => (await (await request(admin, "GET")).json()).plugins;
    const hasCommand = async () => {
      const response = await fetch(web.url + "/api/orgs/" + team.id + "/skill-commands", { headers: { cookie: member.cookie } });
      t.assert.equal(response.status, 200);
      return (await response.json()).names.includes("shop--stock");
    };
    t.assert.equal(await hasCommand(), false);
    t.assert.equal((await request(member, "GET")).status, 403);
    const form = new FormData();
    form.set("zip", new Blob([zip], { type: "application/zip" }), "shop.zip");
    const preview = await request(admin, "POST", form, "/preview");
    t.assert.equal(preview.status, 200);
    const [selected] = (await preview.json()).plugins;
    t.assert.equal(selected.ok, true);
    t.assert.deepEqual(await list(), []);
    form.set("directory", selected.directory);
    form.set("fingerprint", selected.fingerprint);
    t.assert.equal((await request(member, "POST", form)).status, 403);
    const saved = await request(admin, "POST", form);
    t.assert.equal(saved.status, 201);
    const { id } = (await saved.json()).plugin;
    t.assert.deepEqual((await list()).map(p => [p.id, p.name, p.enabled]), [[id, "shop", true]]);
    t.assert.equal((await list())[0].skills[0].command, "shop--stock");
    t.assert.equal(await hasCommand(), true);
    for (const enabled of [false, true]) {
      const body = JSON.stringify({ id, enabled });
      t.assert.equal((await request(member, "PATCH", body)).status, 403);
      t.assert.equal((await request(admin, "PATCH", body)).status, 200);
      t.assert.equal((await list())[0].enabled, enabled);
      t.assert.equal(await hasCommand(), enabled);
    }
    t.assert.equal((await request(member, "DELETE", JSON.stringify({ id }))).status, 403);
    t.assert.equal((await request(admin, "DELETE", JSON.stringify({ id }))).status, 200);
    t.assert.deepEqual(await list(), []);
    t.assert.equal(await hasCommand(), false);
  } finally {
    await web.stop();
  }
});
