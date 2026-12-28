import { visitorPage } from "../analytics-page.mjs";
import { startFakeSlack } from "../fake-slack.mjs";
import { test } from "../harness.mjs";

test("Slack consent distinguishes Back, cancellation, Web chat and a successful retry", async t => {
  const admin = await t.user("Admin");
  const team = await t.team(admin, "Demo team");
  const fake = await startFakeSlack({ teamId: "TRETURN" });
  let web;
  try {
    web = await t.stack.startWeb("slack-configured", fake.env);
    const page = await visitorPage(t, admin);
    const link = name => page.getByRole("link", { name, exact: true });
    const events = (name, action) => t.posthog.events.filter(e => e.event === name &&
      e.properties.org_id === team.id && (!action || e.properties.action === action));
    const received = (name, action) => t.waitFor(() => events(name, action)[0],
      { message: [name, action].join(" "), timeout: 20_000 });
    await page.goto(web.url + "/setup");
    await link("Add to Slack").click({ timeout: 60_000 });
    await link("Allow").waitFor();
    await page.goBack();
    const abandoned = await received("waka_slack_oauth_abandoned_return");
    t.assert.equal(abandoned.properties.entry_point, "setup");
    t.assert.equal(abandoned.properties.surface, "setup");
    t.assert.ok(abandoned.properties.duration_ms >= 0);

    // Cancelling an install that started on the setup page is reported there.
    await page.goto(web.url + "/setup");
    await link("Add to Slack").click();
    await link("Cancel").click();
    await page.waitForURL(web.url + "/setup");
    await link("Retry").waitFor();
    t.assert.equal(await link("Use Web chat for now").count(), 0);
    const cancelled = await received("waka_slack_notice_interacted", "shown");
    t.assert.deepEqual([cancelled.properties.surface, cancelled.properties.result], ["setup", "denied"]);

    await page.goto(web.url + "/channels");
    await link("Add to Slack").click();
    await link("Cancel").waitFor();
    const state = new URL(page.url()).searchParams.get("state");
    await link("Cancel").click();
    await page.waitForURL(web.url + "/channels");
    await link("Retry").waitFor();
    const notice = await t.waitFor(() => events("waka_slack_notice_interacted", "shown")[1], { message: "second notice shown", timeout: 20_000 });
    t.assert.equal(notice.properties.result, "denied");
    t.assert.equal(notice.properties.surface, "channels");
    await t.screenshot(page, "slack-cancelled", { caption: "After cancellation, the admin can retry or start using Web chat." });
    await link("Use Web chat for now").click();
    await page.waitForURL("**/chat");
    await received("waka_slack_notice_interacted", "use_web");

    await page.goto(web.url + "/channels?slack=exchange_failed");
    await page.waitForURL(web.url + "/channels");
    await page.getByRole("alert").getByRole("button", { name: "Close" }).click();
    await received("waka_slack_notice_interacted", "dismiss");
    await page.goto(web.url + "/channels?slack=invalid_state");
    await page.waitForURL(web.url + "/channels");
    // Analytics starts after a session check. Retry leaves the page, so a click before that is lost: wait for the fourth notice.
    await t.waitFor(() => events("waka_slack_notice_interacted", "shown").length === 4, { message: "fourth notice shown", timeout: 20_000 });
    await link("Retry").click();
    await link("Allow").click();
    await received("waka_slack_notice_interacted", "retry");
    await received("waka_slack_onboarding_channels", "shown");
    await t.screenshot(page, "slack-picker", { caption: "After reconnecting, the channel picker can be skipped." });
    await page.getByRole("button", { name: "Skip for now" }).click();
    await received("waka_slack_onboarding_channels", "skipped");
    const open = page.locator('a[href^="https://slack.com/app_redirect"]');
    await open.evaluate(el => el.addEventListener("click", e => e.preventDefault()));
    await open.click();
    await received("waka_channel_opened");
    t.assert.equal(events("waka_slack_oauth_abandoned_return").length, 1);
    t.assert.equal(events("waka_slack_notice_interacted", "shown").length, 4);
    t.assert.equal(events("waka_slack_onboarding_channels", "shown").length, 1);
    t.assert.ok(state && !JSON.stringify(t.posthog.events).includes(state));
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web?.stop();
    await fake.close();
  }
}, { timeout: 240_000 });

test("Slack install failures on login show a single anonymous notice", async t => {
  const page = await visitorPage(t);
  await page.goto("/login?slack=denied&state=private-state");
  await page.getByRole("alert").filter({ hasText: /cancelled in Slack/ }).waitFor();
  const notices = () => t.posthog.events.filter(e => e.event === "waka_slack_notice_interacted" && e.properties.surface === "login");
  const notice = await t.waitFor(() => notices()[0], { timeout: 20_000, message: "login notice" });
  t.assert.equal(notice.properties.result, "denied");
  t.assert.equal(notice.properties.action, "shown");
  t.assert.equal(notice.properties.org_id, undefined);
  t.assert.ok(!JSON.stringify(notice).includes("private-state"));
  t.assert.equal(notices().length, 1);
  await t.screenshot(page, "slack-login", { caption: "Signed-out visitors see why Slack was not connected." });
  t.assert.deepEqual(page.errors, []);
});
