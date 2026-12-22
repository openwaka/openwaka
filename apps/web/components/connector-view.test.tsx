import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { LocaleProvider } from "@/lib/i18n";
import { ServiceGrid } from "./connector-view";

const componentsDir = path.dirname(fileURLToPath(import.meta.url));

const empty = { active: 0, reconnecting: 0, expired: 0 };
const gmail = {
  service: "gmail", displayName: "Gmail", description: "Email inbox", iconUrl: null,
  searchAliases: [], categoryIds: [], usage: 0,
  accounts: {
    ...empty, active: 4, expired: 1,
    team: { ...empty, active: 1, expired: 1 },
    personal: { ...empty, active: 3 },
  },
};

describe("integration cards", () => {
  it("shows both active counts in each locale and keeps the expired warning", () => {
    for (const [locale, label] of [
      ["en", "1 Team · 3 Private"], ["zh", "1 团队 · 3 私有"],
      ["pt-BR", "1 da equipe · 3 privados"], ["de", "1 Team · 3 Privat"],
    ] as const) {
      const html = renderToStaticMarkup(
        <LocaleProvider initialLocale={locale}><ServiceGrid services={[gmail]} /></LocaleProvider>,
      );
      assert.ok(html.includes(`>${label}<`));
      assert.match(html, /bg-warning-dot/);
    }
  });

  it("shows shared accounts between team and private ones", () => {
    const card = (shared: number) => ({ ...gmail, accounts: { ...gmail.accounts, shared: { ...empty, active: shared } } });
    for (const [locale, one, two] of [
      ["en", "1 Team · 1 Shared · 3 Private", "1 Team · 2 Shared · 3 Private"], ["zh", "1 团队 · 1 共享 · 3 私有", "1 团队 · 2 共享 · 3 私有"],
      ["pt-BR", "1 da equipe · 1 compartilhado · 3 privados", "1 da equipe · 2 compartilhados · 3 privados"],
      ["de", "1 Team · 1 Geteilt · 3 Privat", "1 Team · 2 Geteilt · 3 Privat"],
    ] as const) {
      const html = renderToStaticMarkup(
        <LocaleProvider initialLocale={locale}><ServiceGrid services={[card(1), { ...card(2), service: "drive" }]} /></LocaleProvider>,
      );
      assert.ok(html.includes(`>${one}<`) && html.includes(`>${two}<`), locale);
    }
  });

  it("omits inactive scopes and keeps the total for a legacy catalog", () => {
    const accounts = { ...empty, active: 2 };
    const render = (team: typeof empty, personal: typeof empty) => renderToStaticMarkup(
      <LocaleProvider initialLocale="en">
        <ServiceGrid services={[{ ...gmail, accounts: { ...accounts, team, personal } }]} />
      </LocaleProvider>,
    );
    assert.match(render(accounts, empty), />2 Team</);
    assert.match(render(empty, accounts), />2 Private</);
    const html = renderToStaticMarkup(
      <LocaleProvider initialLocale="en"><ServiceGrid services={[{ ...gmail, accounts }]} /></LocaleProvider>,
    );
    assert.match(html, />2 Active</);
  });

  it("keeps an expired team warning on the single active private card", () => {
    const accounts = {
      ...empty, active: 1, expired: 1,
      team: { ...empty, expired: 1 }, personal: { ...empty, active: 1 },
    };
    const html = renderToStaticMarkup(
      <LocaleProvider initialLocale="pt-BR">
        <ServiceGrid services={[{ ...gmail, accounts }]} />
      </LocaleProvider>,
    );
    assert.match(html, />1 privado</);
    assert.match(html, /aria-label="Sessão expirada"/);
    assert.doesNotMatch(html, /da equipe/);
  });

  it("renders each service once and shows its aggregate status when no account is active", () => {
    const services = [
      gmail,
      { ...gmail, service: "crm", displayName: "Sales",
        accounts: { ...empty, expired: 1, team: { ...empty, expired: 1 }, personal: empty } },
      { ...gmail, service: "drive", displayName: "Drive",
        accounts: { ...empty, reconnecting: 1, team: empty, personal: { ...empty, reconnecting: 1 } } },
    ];
    const html = renderToStaticMarkup(
      <LocaleProvider initialLocale="en"><ServiceGrid services={services} /></LocaleProvider>,
    );
    assert.equal(html.match(/href="\/connector\/gmail"/g)?.length, 1);
    assert.match(html, />1 Team · 3 Private</);
    assert.match(html, />Sign-in expired</);
    assert.match(html, />Reconnecting</);
    assert.doesNotMatch(html, /<section|href="#/);
  });
});

describe("ConnectorView category list scroll layout", () => {
  it("keeps the filter column sticky on desktop and bounds the category list height with internal scroll", () => {
    const source = fs.readFileSync(path.join(componentsDir, "connector-view.tsx"), "utf8");
    assert.match(source, /md:sticky md:top-6/);
    assert.match(source, /data-testid="connector-category-list"/);
    assert.match(source, /max-h-\[min\(420px,calc\(100dvh-280px\)\)\]/);
    assert.match(source, /max-md:max-h-\[320px\]/);
    assert.match(source, /overflow-x-hidden overflow-y-auto overscroll-contain/);
    assert.match(source, /min-h-\[36px\] shrink-0/);
    assert.match(source, /from-card via-card\/85 to-transparent/);
    assert.match(source, /el\.scrollTop \+= activeRect\.bottom - elRect\.bottom/);
    assert.doesNotMatch(source, /active\.scrollIntoView/);
  });
});
