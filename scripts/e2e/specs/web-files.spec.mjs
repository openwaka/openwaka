import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, copyFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "../harness.mjs";
import { visitorPage } from "../analytics-page.mjs";

test("files: team and private downloads, pagination and Chinese phone layout", async t => {
  const admin = await t.user("Files Admin");
  const team = await t.team(admin, "Files Team");
  const member = await t.member(admin, team, "Files Member");
  const dir = join(t.stack.env.WAKA_LOCAL_BLOB_DIR, "objects");
  await mkdir(dir, { recursive: true });
  // Seed the local store's documented format, as the storage and web-upload tests do.
  async function file(key, text) {
    const bytes = Buffer.from(text);
    await writeFile(join(dir, createHash("sha256").update(key).digest("hex")), Buffer.concat([
      Buffer.from(JSON.stringify({ key, etag: '"fixture"', mtime: new Date().toISOString(), contentType: "text/plain", metadata: {} }) + "\n"), bytes,
    ]));
  }
  await file(`${team.id}/team/workspace/outputs/Reports/报价 #1.txt`, "Team report contents");
  await file(`${team.id}/member/${member.userId}/workspace/outputs/Private.txt`, "Private report contents");
  await file(`${team.id}/team/workspace/drafts/connectors/secret.json`, "Not for the file browser");
  for (let i = 0; i < 105; i++) await file(`${team.id}/team/workspace/inbox/attachment-${String(i).padStart(3, "0")}.txt`, "Attachment");
  // Web chat and WhatsApp uploads, and files that Setall sent, each sit in a folder named after a hash.
  await file(`${team.id}/member/${member.userId}/workspace/inbox/${"3fa91c".repeat(4)}/合同 2027.pdf`, "Uploaded contract");
  await file(`${team.id}/member/${member.userId}/workspace/outputs/shared/${"9b".repeat(32)}/Forecast.xlsx`, "Sent forecast");
  const page = await visitorPage(t, member, { viewport: { width: 1280, height: 800 } });
  await page.goto("/files");
  await page.getByRole("heading", { name: "Files", exact: true }).waitFor();
  await page.getByRole("link", { name: "Made by Setall", exact: true }).click();
  await page.getByRole("link", { name: "Reports", exact: true }).click();
  const report = page.getByRole("link", { name: "报价 #1.txt", exact: true });
  await report.waitFor();
  // The folder is in the address: a reload stays in it, and Back goes up one folder at a time.
  await page.reload();
  await report.waitFor();
  await page.goBack();
  await page.getByRole("link", { name: "Reports", exact: true }).waitFor();
  await page.goBack();
  await page.getByText("Attachments sent to Setall in chat.").waitFor();
  t.assert.equal(new URL(page.url()).search, "");
  await page.goto("/files?path=outputs%2FReports");
  await report.waitFor();
  await mkdir(".amp/in/artifacts", { recursive: true });
  const capture = async (target, name, caption) => copyFile(await t.screenshot(target, name, { caption, fullPage: false }), `.amp/in/artifacts/${name}.png`);
  await capture(page, "files-desktop", "A member opens a team folder. Selecting a file downloads it, with no preview or editing controls.");
  async function download(target, name, expected) {
    const pending = target.waitForEvent("download");
    await target.getByRole("link", { name, exact: true }).click();
    const result = await pending;
    t.assert.equal(result.suggestedFilename(), name);
    t.assert.equal(await readFile(await result.path(), "utf8"), expected);
  }
  await download(page, "报价 #1.txt", "Team report contents");
  await download(page, "报价 #1.txt", "Team report contents");
  // A stale link still records only a request, never a successful download.
  const teamKey = `${team.id}/team/workspace/outputs/Reports/报价 #1.txt`;
  await rm(join(dir, createHash("sha256").update(teamKey).digest("hex")));
  const refused = page.waitForEvent("download");
  await page.getByRole("link", { name: "报价 #1.txt", exact: true }).click();
  t.assert.ok(await (await refused).failure());
  await file(teamKey, "Team report contents");
  await page.getByRole("tab", { name: "Only you", exact: true }).click();
  await page.getByRole("link", { name: "Made by Setall", exact: true }).click();
  await download(page, "Private.txt", "Private report contents");
  await page.getByRole("link", { name: "shared", exact: true }).click();
  await download(page, "Forecast.xlsx", "Sent forecast");
  await page.getByRole("link", { name: "Only you", exact: true }).click();
  await page.getByRole("link", { name: "Received", exact: true }).click();
  await download(page, "合同 2027.pdf", "Uploaded contract");
  t.assert.equal(await page.getByText("3fa91c").count(), 0);
  await capture(page, "files-uploads", "Files sent in chat are listed by name, size and date, without the folder they are stored in.");
  const colleague = await t.page(admin, { locale: "zh", viewport: { width: 375, height: 812 } });
  await colleague.goto("/files");
  await colleague.getByRole("link", { name: "做好的", exact: true }).click();
  await colleague.getByRole("link", { name: "Reports", exact: true }).click();
  await colleague.getByRole("link", { name: "报价 #1.txt", exact: true }).waitFor();
  await capture(colleague, "files-phone", "375 px, Chinese: another team member can download the same team file.");
  t.assert.equal(await colleague.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await download(colleague, "报价 #1.txt", "Team report contents");
  await colleague.setViewportSize({ width: 1280, height: 800 });
  await capture(colleague, "files-desktop-zh", "Desktop, Chinese: the same team folder, columns and breadcrumbs.");
  await colleague.setViewportSize({ width: 375, height: 812 });
  await colleague.getByRole("tab", { name: "仅你可见", exact: true }).click();
  await colleague.getByRole("link", { name: "做好的", exact: true }).click();
  await colleague.getByText("还没有文件", { exact: true }).waitFor();
  t.assert.equal(await colleague.getByRole("link", { name: "Private.txt", exact: true }).count(), 0);
  await capture(colleague, "files-private-empty", "An admin's private list is empty. The other member's private file is not visible.");
  const privateURL = `/api/orgs/${team.id}/workspace-files/download?space=personal&path=workspace%2Foutputs%2FPrivate.txt`;
  t.assert.equal((await colleague.request.get(t.stack.webUrl + privateURL)).status(), 404);
  await page.getByRole("tab", { name: "Team files", exact: true }).click();
  await page.getByRole("link", { name: "Received", exact: true }).click();
  await page.getByRole("link", { name: "attachment-000.txt", exact: true }).waitFor();
  t.assert.equal(await page.getByRole("link", { name: "attachment-104.txt", exact: true }).count(), 0);
  await page.getByRole("button", { name: "Next", exact: true }).scrollIntoViewIfNeeded();
  await capture(page, "files-paging", "The first page is bounded. The notice and Next button expose the remaining files.");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("link", { name: "attachment-104.txt", exact: true }).waitFor();
  await page.getByRole("button", { name: "Previous", exact: true }).click();
  await page.getByRole("link", { name: "attachment-000.txt", exact: true }).waitFor();
  const events = () => t.posthog.events.filter(event => event.event === "waka_result_action" && event.properties.surface === "files" && event.properties.org_id === team.id);
  await t.waitFor(() => events().length === 6, { message: "normal, repeated and refused download presses reach the local analytics collector" });
  for (const event of events()) {
    t.assert.equal(event.properties.evidence, "requested");
    t.assert.equal(event.properties.$groups.team, team.id);
    t.assert.doesNotMatch(JSON.stringify(event), /Private\.txt|报价|合同|Forecast|workspace|cursor|secret\.json/);
  }
  const optedOut = await visitorPage(t, member);
  await optedOut.addInitScript(() => localStorage.setItem("__ph_opt_in_out_phc_e2e", "0"));
  await optedOut.goto("/files");
  await optedOut.getByRole("link", { name: "Made by Setall", exact: true }).click();
  await optedOut.getByRole("link", { name: "Reports", exact: true }).click();
  await download(optedOut, "报价 #1.txt", "Team report contents");
  await optedOut.goto("/pages");
  t.assert.equal(events().length, 6);
  // Changing the active team discards the old folder and its cached private entries.
  const other = await t.team(member, "Other Files Team");
  await file(`${other.id}/team/workspace/outputs/Other.txt`, "Other team contents");
  await page.goto("/files");
  await page.getByRole("link", { name: "Made by Setall", exact: true }).click();
  await download(page, "Other.txt", "Other team contents");
  await t.waitFor(() => t.posthog.events.some(event => event.event === "waka_result_action" && event.properties.surface === "files" && event.properties.org_id === other.id && event.properties.$groups.team === other.id), { message: "download belongs to the newly selected team" });
  // Read-only workbench smoke check after adding the navigation entry.
  for (const path of ["/activity", "/goals", "/pages", "/channels", "/reminders", "/connector", "/skills"]) {
    const response = await optedOut.goto(path);
    t.assert.equal(response.status(), 200, path);
    await optedOut.locator("h1").first().waitFor();
    await optedOut.waitForLoadState("networkidle");
    t.assert.deepEqual(await optedOut.locator("main [role=alert]").allTextContents(), [], path);
  }
  // The wide sidebar puts the list of skills in the place of the pages, and its title leads back to them.
  const back = optedOut.getByRole("button", { name: "Skills", exact: true });
  if (await back.isVisible()) await back.click();
  await optedOut.getByRole("link", { name: "Files", exact: true }).click();
  await optedOut.getByRole("link", { name: "Received", exact: true }).waitFor();
  await capture(optedOut, "files-root", "The Files entry sits beside Docs and says what the two folders hold.");
  t.assert.equal(events().length, 6, "opted-out download sends no product event");
  await t.stack.db.query('DELETE FROM member WHERE "organizationId" = $1 AND "userId" = $2', [team.id, admin.userId]);
  await colleague.getByRole("tab", { name: "团队文件", exact: true }).click();
  await colleague.getByText("无法读取文件。请确认团队和访问权限后重试。", { exact: true }).waitFor();
  await capture(colleague, "files-access-removed", "375 px, Chinese: a removed member cannot load another folder and sees the access error.");
  const noStorage = await t.stack.startWeb("files-no-storage", { WAKA_LOCAL_BLOB_DIR: "" });
  try {
    const unconfigured = await t.page(member, { viewport: { width: 1280, height: 800 } });
    await unconfigured.goto(noStorage.url + "/files");
    await unconfigured.getByText("This installation has no workspace storage. Ask your deployment admin to enable it, then ask Setall to save a file.", { exact: true }).waitFor();
    await capture(unconfigured, "files-no-storage", "Without configured storage, the page explains who can enable it and how files are saved.");
    t.assert.deepEqual(unconfigured.errors, []);
  } finally {
    await noStorage.stop();
  }
  t.assert.deepEqual(page.errors, []);
  t.assert.deepEqual(colleague.errors, []);
  t.assert.deepEqual(optedOut.errors, []);
  await writeFile(".amp/in/artifacts/files-analytics.json", JSON.stringify({
    events: t.posthog.events.filter(event => event.event === "waka_result_action" && event.properties.surface === "files"),
    checked: ["normal download", "repeated press", "refused download", "capture disabled", "team switch"],
  }, null, 2));
}, { timeout: 360_000 });
