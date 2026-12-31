import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { LocaleProvider } from "@/lib/i18n";
import { LOCALES } from "@/lib/locale";
import { CountriesBlocked } from "./whatsapp-link-dialog";

test("the notice names the refused countries and the other chat apps in every language", () => {
  const texts = LOCALES.map((locale) => renderToStaticMarkup(
    <LocaleProvider initialLocale={locale}><CountriesBlocked countries={["BR", "ID"]} /></LocaleProvider>,
  ));
  const names = { en: "Brazil and Indonesia", zh: "巴西和印度尼西亚", "pt-BR": "Brasil e Indonésia", de: "Brasilien und Indonesien" };
  for (const [index, locale] of LOCALES.entries()) {
    assert.ok(texts[index].includes(names[locale]), texts[index]);
    assert.match(texts[index], /WhatsApp.*Telegram.*Slack/);
  }
  assert.equal(new Set(texts).size, LOCALES.length);
});
