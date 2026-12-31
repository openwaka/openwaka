import { test, waitFor } from "../harness.mjs";

/** Four seconds of WebM (VP8, one frame a second), which every browser of the suite can decode. */
const VIDEO = Buffer.from(
  "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAMFEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHGTbuMU6uEElTDZ1OsggETTbuMU6uEHFO7a1OsggK57A" +
  "EAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRM" +
  "YXZmV0GETGF2ZkSJiECvQAAAAAAAFlSua8iuAQAAAAAAAD/XgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhDuaygDgkLCBoLqBWpqBAlWwhFW5gQESVMNn0HNzzWPAi2PFiA" +
  "AAAAAAAAABZ8iYRaOHRU5DT0RFUkSHi0xhdmMgbGlidnB4Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowNC4wMDAwMDAwMDAAH0O2dUFL54EAo8aBAACAcAUAnQEqoABaAAjHCIWFiJmEiC8CAnTyQOgs" +
  "aqk13EOqpNdxDqqTXcQ6qk13EOqpNdxDpgD+2iUTdh39etLc24gAo9CBA+iAsAUAnQEqoABaAAGHCIWFiJmEiAiCAnWqAgZ5laYaqk13EOqpNdxDqqTXcQ6qk13EOqpNdxDeAP7wm0PtTBJGUv/+vR" +
  "/+ej/89H+cAKPSgQfQgPAFAJ0BKqAAWgABBwiFhYiZhIgFggJ1qgP4AgaaFaYaqk13EOqpNdxDqqTXcQ6qk13EOqpNdxDeAP70iIf+B+XThjw/+8+fufP3Pn/OMKPYgQu4gBAGAJ0BKqAAWgAAxwiF" +
  "hYiZhIgEAgLsugP4AgbONQPnTp0dZs2bNmzZs2bNmzZs2bNmzZs2bNmzY8D++CNv/5Ka/xty1f/yn75T98p+/5RYp5zVABxTu2vHu4+zgQC3iveBAfGCAWjwgQO7kLOCA+i3iveBAfGCAWjwgUu7kL" +
  "OCB9C3iveBAfGCAWjwgZ27kLOCC7i3iveBAfGCAWjwgfE=", "base64");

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
  const input = page.getByRole("textbox", { name: "Message Setall" });
  const send = page.getByRole("button", { name: "Send", exact: true });
  const picker = page.locator('input[type=file]');
  const chips = page.locator('form li[data-status]');
  await input.fill(draft);
  // A file rejected by the size limit blocks even a text-only send.
  await picker.evaluate(el => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(100 * 1024 * 1024 + 1)], "oversize.bin"));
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

test("an attached video plays and seeks in the sent message", async (t) => {
  const user = await t.user("Attached video");
  await t.team(user, "Attached video team");
  const page = await t.page(user);
  const messages = [{ id: "assistant-1", role: "assistant", parts: [{ type: "text", text: "Ready for files." }] }];
  await page.route(/\/eve\/v1\/web(?:\?|$)/, async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { messages } });
    messages.push({ id: "user-1", role: "user", parts: route.request().postDataJSON().messages.at(-1).parts });
    return route.fulfill({ status: 403, body: "Fixture rejection" });
  });
  const answers = [];
  page.on("response", response => {
    if (/\/uploads\/[a-f0-9]{24}\/recording\.webm$/.test(response.url())) {
      answers.push({ status: response.status(), range: response.headers()["content-range"] });
    }
  });
  await page.goto("/chat");
  await page.getByText("Ready for files.").waitFor();
  await page.locator("input[type=file]").setInputFiles({ name: "recording.webm", mimeType: "video/webm", buffer: VIDEO });
  await page.locator("form li[data-status=ready]").waitFor();
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await waitFor(() => messages.length === 2, { message: "the message with the video" });
  // The saved history now has the message, as after an accepted send.
  await page.reload();
  const video = page.locator("[data-chat-media=video] video");
  await video.waitFor();
  const seek = await video.evaluate(async el => {
    if (el.readyState < 1) await new Promise((resolve, reject) => { el.onloadedmetadata = resolve; el.onerror = () => reject(new Error("The video did not load")); });
    const seeked = new Promise(resolve => { el.onseeked = resolve; });
    el.currentTime = 3;
    await seeked;
    return { duration: el.duration, at: el.currentTime };
  });
  t.assert.deepEqual(seek, { duration: 4, at: 3 });
  await video.evaluate(el => { el.muted = true; el.currentTime = 0; return el.play(); });
  await waitFor(() => video.evaluate(el => el.currentTime > 0.5), { message: "the video to play" });
  t.assert.ok(answers.length > 0);
  for (const { status, range } of answers) {
    t.assert.equal(status, 206);
    t.assert.match(range, new RegExp(`^bytes \\d+-\\d+/${VIDEO.length}$`));
  }
  await t.screenshot(page, "attached-video", { caption: "The attached recording plays in the sent message." });
});
