import { test, waitFor } from "../harness.mjs";

test("failed chat attachments block sending until retried or explicitly removed", async (t) => {
  const user = await t.user("Upload recovery");
  const team = await t.team(user, "Upload recovery team");
  const page = await t.page(user);
  const draft = "Summarize these attachments.";
  const posts = [];
  // Seed the history to suppress the automatic greeting. Reject sends locally so the composer restores the draft.
  await page.route(/\/eve\/v1\/web(?:\?|$)/, async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { messages: [
      { id: "assistant-1", role: "assistant", parts: [{ type: "text", text: "Ready for files." }] },
    ] } });
    posts.push(route.request().postDataJSON().messages.at(-1).parts);
    return route.fulfill({ status: 403, body: "Fixture rejection" });
  });
  const attempts = [];
  await page.route(/\/uploads\?/, route => {
    const name = new URL(route.request().url()).searchParams.get("name");
    attempts.push(name);
    if (name === "screenshot.png" && attempts.filter(value => value === name).length === 1) {
      return route.fulfill({ status: 422, body: "Fixture upload failure" });
    }
    return route.continue();
  });
  await page.goto("/chat");
  await page.getByText("Ready for files.").waitFor();
  const input = page.getByRole("textbox", { name: "Message Waka" });
  const send = page.getByRole("button", { name: "Send", exact: true });
  const picker = page.locator('input[type=file]');
  const chips = page.locator('form li[data-status]');
  await input.fill(draft);
  // A file rejected by the size limit blocks even a text-only send.
  await picker.evaluate(el => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(25 * 1024 * 1024 + 1)], "oversize.bin"));
    el.files = transfer.files;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await chips.locator('[role=alert]').waitFor();
  t.assert.ok(await send.isDisabled());
  await input.press("Enter");
  t.assert.equal(await input.inputValue(), draft);
  t.assert.deepEqual(posts, []);

  const files = ["sales.csv", "cost.csv"].map(name => ({ name, mimeType: "text/csv", buffer: Buffer.from("file\n" + name) }));
  await picker.setInputFiles(files);
  await page.locator('form li[data-status=ready]').nth(1).waitFor();
  t.assert.ok(await send.isDisabled());
  await page.getByRole("button", { name: "Remove oversize.bin" }).click();
  t.assert.ok(await send.isEnabled());
  await send.click();
  await page.getByText("The message wasn't sent. Try again.").waitFor();
  t.assert.equal(await input.inputValue(), draft);
  t.assert.deepEqual(posts[0].filter(p => p.type === "file").map(p => p.filename), files.map(f => f.name));
  t.assert.equal(posts[0].find(p => p.type === "text").text, draft);

  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=", "base64");
  await input.evaluate((el, bytes) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(bytes)], "screenshot.png", { type: "image/png" }));
    // Firefox drops the supplied files from a constructed ClipboardEvent.
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: data });
    el.dispatchEvent(paste);
  }, [...png]);
  const retry = page.getByRole("button", { name: "Retry screenshot.png" });
  await retry.waitFor();
  t.assert.ok(await send.isDisabled());
  await input.press("Enter");
  t.assert.equal(await input.inputValue(), draft);
  t.assert.equal(posts.length, 1);
  await t.screenshot(page, "mixed-upload-failure", { caption: "The draft and both uploaded files remain available while the failed screenshot blocks sending." });
  await retry.click();
  await waitFor(() => send.isEnabled(), { message: "the retried upload to enable sending" });
  await t.screenshot(page, "retried-upload", { caption: "Retrying the screenshot enables sending all three files together." });
  await input.press("Enter");
  await page.getByText("The message wasn't sent. Try again.").waitFor();
  t.assert.equal(posts.length, 2);
  t.assert.equal(posts[1].find(p => p.type === "text").text, draft);
  const parts = posts[1].filter(p => p.type === "file");
  const expected = [...files, { name: "screenshot.png", buffer: png }];
  t.assert.deepEqual(parts.map(p => p.filename), expected.map(f => f.name));
  for (const [index, part] of parts.entries()) {
    t.assert.ok(part.url.startsWith(`/api/orgs/${team.id}/uploads/`));
    const response = await page.request.get(t.stack.webUrl + part.url);
    t.assert.equal(response.status(), 200);
    t.assert.deepEqual(await response.body(), expected[index].buffer);
  }
  t.assert.deepEqual(attempts.sort(), ["cost.csv", "sales.csv", "screenshot.png", "screenshot.png"]);
  // A selection above the file count limit also needs an explicit decision about the skipped files.
  await picker.setInputFiles(Array.from({ length: 8 }, (_, i) => ({ name: `extra-${i}.txt`, mimeType: "text/plain", buffer: Buffer.from("extra") })));
  await page.getByText("Limit: 10 files. Files skipped: 1.").waitFor();
  await page.locator('form li[data-status=ready]').nth(9).waitFor();
  t.assert.ok(await send.isDisabled());
  await input.press("Enter");
  t.assert.equal(posts.length, 2);
  await page.getByRole("button", { name: "Continue without skipped files" }).click();
  t.assert.ok(await send.isEnabled());
  t.assert.equal(await input.inputValue(), draft);
});
