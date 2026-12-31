import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { productProperties } from "@/lib/analytics/product-events";
import { SlackNotice } from "@/components/bots-view";
import { DICTIONARY, LocaleProvider } from "@/lib/i18n";
import { LOCALES } from "@/lib/locale";
import { slackResultNotice } from "@/lib/slack-connection-view";

test("/channels?slack=connected shows four localized next steps only on success", () => {
  for (const initialLocale of LOCALES) {
    const render = (result: string) => {
      const notice = slackResultNotice(result);
      assert.ok(notice);
      return renderToStaticMarkup(
        <LocaleProvider initialLocale={initialLocale}>
          <SlackNotice notice={notice} onDismiss={() => {}} />
        </LocaleProvider>,
      );
    };
    const html = render("connected");
    const copy = DICTIONARY[initialLocale];
    assert.match(html, /role="status"/);
    assert.doesNotMatch(html, /href="\/chat"/);
    assert.ok(html.includes(copy.slackNextSteps));
    assert.equal(html.match(/<li>/g)?.length, 4);
    assert.match(html, /@Setall.*@Setall/);
    assert.match(html, /href="\/connector"/);
    assert.match(html, /\bhelp\b/);
    assert.ok(html.includes(`aria-label="${copy.close}"`));
    const error = render("invalid_state");
    assert.match(error, /role="alert"/);
    assert.doesNotMatch(error, /<ol|href="\/connector"/);
  }
});

test("a failed Slack install offers Web chat only after required setup and retry only with an install URL", () => {
  const notice = slackResultNotice("denied")!;
  for (const initialLocale of LOCALES) {
    const render = (setupRequired: boolean, retryUrl?: string) => renderToStaticMarkup(
      <LocaleProvider initialLocale={initialLocale}>
        <SlackNotice notice={notice} setupRequired={setupRequired} retryUrl={retryUrl} onDismiss={() => {}} />
      </LocaleProvider>,
    );
    const copy = DICTIONARY[initialLocale];
    const allowed = render(false, "/install");
    assert.match(allowed, /href="\/chat"/);
    assert.ok(allowed.includes(copy.slackUseWeb));
    assert.ok(allowed.includes(copy.retry));
    const locked = render(true, "/install");
    assert.match(locked, /href="\/install"/);
    assert.doesNotMatch(locked, /href="\/chat"/);
    assert.doesNotMatch(render(false), /href="\/install"/);
  }
});

test("a failed Slack install on the setup page offers another try there, not Web chat", () => {
  const html = renderToStaticMarkup(
    <LocaleProvider initialLocale="en">
      <SlackNotice surface="setup" notice={slackResultNotice("denied")!} retryUrl="/install?from=setup" onDismiss={() => {}} />
    </LocaleProvider>,
  );
  assert.match(html, /href="\/install\?from=setup"/);
  assert.doesNotMatch(html, /href="\/chat"/);
  assert.equal(productProperties("waka_slack_notice_interacted", { surface: "setup" })?.surface, "setup");
});

test("Slack notice interactions retain the validated result and drop URLs and unknown codes", () => {
  for (const result of ["denied", "invalid_state", "workspace_taken", "exchange_failed", "forbidden", "not_configured",
    "email_required", "sign_in_required", "team_limit"]) {
    const notice = slackResultNotice(result)!;
    for (const action of ["shown", "retry", "use_web", "dismiss"]) {
      const fields = { surface: "channels", result: notice.result, action, retryUrl: "/install" };
      assert.deepEqual(productProperties("waka_slack_notice_interacted", fields), { surface: "channels", result, action });
    }
  }
  assert.deepEqual(productProperties("waka_slack_notice_interacted", { result: "unknown" }), {});
});
