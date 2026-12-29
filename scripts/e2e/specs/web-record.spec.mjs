import { test } from "../harness.mjs";

test("record, discard and send a walkthrough without uploading during capture or preview", async t => {
  const admin = await t.user("Sam");
  const team = await t.team(admin, "Studio");
  const member = await t.member(admin, team, "Jo");
  const page = await t.page(member);
  const uploads = [];
  page.on("request", request => {
    if (request.url().includes("/uploads") && request.method() === "POST") uploads.push(request.url());
  });
  // Real browser encoder, a synthetic screen for the picker and no access to the computer's microphone.
  await page.addInitScript(() => {
    window.micRequests = 0;
    navigator.mediaDevices.getUserMedia = async () => {
      window.micRequests++;
      throw new DOMException("Denied", "NotAllowedError");
    };
    navigator.mediaDevices.getDisplayMedia = async options => {
      window.options = options;
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 360;
      const context = canvas.getContext("2d");
      const stream = canvas.captureStream(12);
      window.track = stream.getVideoTracks()[0];
      const draw = () => {
        if (stream.getVideoTracks()[0].readyState === "ended") return;
        context.fillStyle = "#E9F1FF";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = "#122259";
        context.font = "28px sans-serif";
        context.fillText("Order review", 50, 80);
        context.fillText("Filter refunded orders", 50, 144);
        context.fillRect(50, 260, 100 + performance.now() % 300, 10);
        requestAnimationFrame(draw);
      };
      draw();
      return stream;
    };
  });
  await page.goto("/skills");
  await page.getByRole("button", { name: "Teach with video" }).click();
  const dialog = page.getByRole("dialog");
  const mic = dialog.getByRole("checkbox");
  const start = dialog.getByRole("button", { name: "Choose screen and record" });
  await t.screenshot(page, "choose", { caption: "A member can record or choose a file. Microphone access is requested separately." });
  t.assert.ok(await mic.isChecked());
  await start.click();
  await dialog.getByText(/Microphone unavailable/).waitFor();
  t.assert.equal(await page.evaluate(() => window.track.readyState), "ended");
  await mic.uncheck();
  for (const discard of [true, false]) {
    await start.click();
    await dialog.getByText(/0:01/).waitFor();
    await page.keyboard.press("Escape");
    await page.mouse.click(3, 3);
    t.assert.equal(await page.evaluate(() => window.track.readyState), "live");
    const other = await page.context().newPage();
    await other.bringToFront();
    await page.bringToFront();
    await other.close();
    await dialog.getByRole("button", { name: "Stop and preview" }).click();
    await dialog.locator("video").waitFor();
    await page.waitForFunction(() => document.querySelector("video")?.readyState >= 1);
    t.assert.equal(await page.evaluate(() => window.track.readyState), "ended");
    t.assert.equal(await page.evaluate(() => window.micRequests), 1);
    t.assert.equal(await page.evaluate(() => window.options.video.frameRate.max), 24);
    t.assert.equal(uploads.length, 0);
    if (discard) await dialog.getByRole("button", { name: "Discard and start over" }).click();
  }
  await dialog.getByRole("textbox").fill("Exclude refunds.");
  await page.keyboard.press("Escape");
  await page.mouse.click(3, 3);
  const confirmation = page.waitForEvent("dialog").then(async prompt => {
    t.assert.equal(prompt.type(), "confirm");
    await prompt.dismiss();
  });
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await confirmation;
  t.assert.equal(await dialog.getByRole("textbox").inputValue(), "Exclude refunds.");
  await t.screenshot(page, "preview", { caption: "Review the local video and add a rule before sending it to chat." });
  await dialog.getByRole("button", { name: "Send to chat" }).click();
  await page.waitForURL(/\/chat/);
  await page.getByText(/walkthrough\.(webm|mp4)/).first().waitFor();
  await page.getByText("Uploading…", { exact: true }).waitFor({ state: "hidden" });
  t.assert.equal(uploads.length, 1);
  t.assert.ok(await page.locator("textarea").evaluateAll(nodes => nodes.some(node => node.value.includes("Exclude refunds."))));
  await t.screenshot(page, "chat", { caption: "The author decides whether to send the message." });
  t.assert.deepEqual(page.errors, []);
}, { timeout: 150000 });
