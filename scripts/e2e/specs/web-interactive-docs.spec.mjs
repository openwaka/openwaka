import { execFileSync } from "node:child_process";
import { test } from "../harness.mjs";

// Use the same publisher and renderer as the agent, with this run's local database and blobs.
function publish(t, actor) {
  const html = `<!doctype html><html lang="en"><head><style>
    body{margin:0;background:#f6f7f9;color:#182033;font:16px system-ui}
    main{max-width:940px;margin:8vh auto;padding:0 28px}h1{font-size:34px;letter-spacing:-1px;margin:0 0 8px}
    p{margin:0;color:#576071}header{display:flex;justify-content:space-between;align-items:end;gap:16px;flex-wrap:wrap}
    label{font-size:14px;color:#535e71}select{font:inherit;font-weight:500;color:#182033;padding:10px;margin-left:10px;min-width:158px;background:white;border:1px solid #bec5cf;border-radius:8px}
    table{width:100%;margin:30px 0;border-spacing:0;background:white;border:1px solid #dce1e8;border-radius:12px}
    td,th{text-align:left;padding:22px;border-bottom:1px solid #e6e9f0}th{font-size:14px;color:#576071}
    td:first-child{font-weight:600}tr:last-child td{border:0}progress{accent-color:#1029d6;width:80px;margin-right:12px}
    td:nth-child(2){color:#167055}tr:first-child td:nth-child(2){color:#a65a10}
    </style></head><body><main><header><div><h1>Client status</h1><p>Delivery review · Week 51</p></div>
    <label>Client<select><option>All clients</option><option>Studio A</option><option>Studio B</option><option>Studio C</option></select></label></header>
    <table><thead><tr><th>Client</th><th>Status</th><th>Progress</th><th>Next step</th></tr></thead><tbody>
    <tr><td>Studio A</td><td>At risk</td><td><progress value="48" max="100"></progress>48%</td><td>Confirm revised scope</td></tr>
    <tr><td>Studio B</td><td>On track</td><td><progress value="82" max="100"></progress>82%</td><td>Review launch plan</td></tr>
    <tr><td>Studio C</td><td>Complete</td><td><progress value="100" max="100"></progress>100%</td><td>Send final handoff</td></tr>
    </tbody></table></main><script>
    document.querySelector('select').onchange = event => {
      for(const row of document.querySelectorAll('tbody tr')) row.hidden = event.target.selectedIndex > 0 && row.cells[0].textContent !== event.target.value;
    };
    </script></body></html>`;
  const markdown = "# Delivery plan\n\n```mermaid\nflowchart LR\n  Review --> Launch\n```\n\n```js\nconst ready = true;\n```";
  const { DATABASE_URL, WAKA_LOCAL_BLOB_DIR } = t.stack.env;
  return JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "-e", `
    const { db, publishDoc, LocalDirBlobStore, sha256Hex } = require("@waka/db");
    const { renderDocMarkdown } = require("./lib/docs-renderer/render");
    const { actor, html, markdown } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    const blobs = new LocalDirBlobStore(process.env.WAKA_LOCAL_BLOB_DIR);
    (async () => {
      const source = Buffer.from(html), bytes = Buffer.from("client,stage\\nA,Review");
      const first = await publishDoc({ actor, blobs, title: "Executive overview", source, bytes: source, assets: [], visibility: "specific", sourceFormat: "html" });
      const createId = crypto.randomUUID(), title = "Project notes";
      const rendered = await renderDocMarkdown({ title, markdown, docId: createId, attachments: [{ name: "plan.csv", size: bytes.length, sha256: sha256Hex(bytes) }] });
      await publishDoc({ actor, blobs, title, createId, bytes: rendered.bytes, source: Buffer.from(markdown), assets: [], attachments: [{ path: "attachments/plan.csv", bytes }] });
      console.log(JSON.stringify([first.doc.id, createId]));
    })().finally(() => db.$client.end());
  `], {
    cwd: new URL("../../../apps/web/", import.meta.url), env: { PATH: process.env.PATH, DATABASE_URL, WAKA_LOCAL_BLOB_DIR },
    input: JSON.stringify({ actor, html, markdown }), encoding: "utf8",
  }));
}

test("specific Docs isolate interactive filters, sharing and Markdown downloads", async t => {
  const owner = await t.user("Sam"), team = await t.team(owner, "Client Services");
  const peer = await t.member(owner, team, "Alex Chen");
  await t.member(owner, team, "Taylor Lee");
  const [id, notes] = publish(t, { organizationId: team.id, userId: owner.userId });
  const page = await t.page(owner, { viewport: { width: 1360, height: 900 } });
  await page.goto("/p/" + id);
  await page.getByText("Specific people", { exact: true }).waitFor({ timeout: 60000 });
  const frame = page.frameLocator("iframe");
  await frame.getByRole("combobox").waitFor();
  t.assert.equal(await frame.locator("body").evaluate(() => window.origin), "null");
  t.assert.equal(await frame.locator("body").evaluate(() => {
    try { return !!window.parent.document; } catch { return false; }
  }), false);
  t.assert.equal(await frame.locator("tbody tr:visible").count(), 3);
  await t.screenshot(page, "interactive-doc-all", { caption: "Only the creator and admins can open this dashboard. All three clients are visible." });
  await frame.getByRole("combobox").selectOption({ label: "Studio B" });
  t.assert.equal(await frame.locator("tbody tr:visible").count(), 1);
  await t.screenshot(page, "interactive-doc-filtered", { caption: "The sandboxed dropdown filters the table to Studio B." });
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const alex = dialog.getByRole("checkbox", { name: /Alex Chen/ });
  await alex.waitFor();
  t.assert.equal(await dialog.getByRole("radio").count(), 3);
  await t.screenshot(page, "share-dialog-3tier", { caption: "Choose specific people, team members, or a public link." });
  const guest = await t.page(peer);
  const access = async () => (await guest.request.get(t.base + "/api/docs/" + id)).status();
  t.assert.equal(await access(), 404);
  await guest.goto("/p/" + id);
  await guest.getByRole("heading", { name: "This doc can't be opened" }).waitFor();
  await t.screenshot(guest, "restricted-reader", { caption: "A teammate without a grant sees the unavailable page." });
  await page.bringToFront();
  await alex.check();
  await dialog.getByRole("button", { name: "Save" }).click();
  await dialog.getByRole("button", { name: "Done" }).waitFor();
  t.assert.equal(await access(), 200);
  await alex.uncheck();
  await dialog.getByRole("button", { name: "Save" }).click();
  await dialog.getByRole("button", { name: "Done" }).click();
  t.assert.equal(await access(), 404);
  await page.goto("/p/" + notes);
  const report = page.frameLocator("iframe");
  await report.locator('.doc-diagram[data-rendered="true"] svg').first().waitFor();
  await report.locator(".doc-code-copy").click();
  await report.locator('.doc-code-copy[data-copied="true"]').waitFor({ timeout: 1500 });
  const download = page.waitForEvent("download");
  await report.locator("a.doc-attachment-link").click();
  t.assert.equal((await download).suggestedFilename(), "plan.csv");
  await t.screenshot(page, "markdown-reader", { caption: "Markdown diagrams, code copy and the attachment download still work." });
  await page.goto("/pages");
  const notesLink = page.getByRole("link", { name: /Project notes/ });
  await notesLink.waitFor();
  await page.getByRole("combobox", { name: "Filter sharing" }).click();
  await page.getByRole("option", { name: "Specific people" }).click();
  await notesLink.waitFor({ state: "hidden" });
  await page.getByRole("link", { name: /Executive overview/ }).waitFor();
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await alex.waitFor();
  await dialog.getByRole("radio", { name: "Public link" }).check();
  t.assert.equal(await access(), 404);
  await dialog.getByRole("button", { name: "Enable public sharing" }).click();
  await dialog.getByText("Sharing saved.").waitFor();
  t.assert.equal(await access(), 200);
  await dialog.getByRole("radio", { name: "Specific people" }).check();
  await dialog.getByRole("button", { name: "Disable public sharing" }).click();
  t.assert.equal(await access(), 200);
  await dialog.getByRole("button", { name: "Confirm disable" }).click();
  await dialog.getByRole("button", { name: "Done" }).click();
  t.assert.equal(await access(), 404);
  t.assert.deepEqual(page.errors, []);
}, { timeout: 150000 });
