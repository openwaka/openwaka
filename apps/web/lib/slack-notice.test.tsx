import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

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
    assert.ok(html.includes(copy.slackNextSteps));
    assert.equal(html.match(/<li>/g)?.length, 4);
    assert.match(html, /@Waka.*@Waka/);
    assert.match(html, /href="\/connector"/);
    assert.match(html, /\bhelp\b/);
    assert.ok(html.includes(`aria-label="${copy.close}"`));
    const error = render("invalid_state");
    assert.match(error, /role="alert"/);
    assert.doesNotMatch(error, /<ol|href="\/connector"/);
  }
});
