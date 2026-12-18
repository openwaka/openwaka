import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { LocaleProvider } from "@/lib/i18n";
import { ConnectedServices, ServiceGrid } from "./connector-view";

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
      ["en", "1 Team · 3 Personal"], ["zh", "1 团队 · 3 个人"],
      ["pt-BR", "1 da equipe · 3 pessoais"], ["de", "1 Team · 3 Persönlich"],
    ] as const) {
      const html = renderToStaticMarkup(
        <LocaleProvider initialLocale={locale}><ServiceGrid services={[gmail]} /></LocaleProvider>,
      );
      assert.ok(html.includes(`>${label}<`));
      assert.match(html, /bg-warning-dot/);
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
    assert.match(render(empty, accounts), />2 Personal</);
    const legacy = [{ ...gmail, accounts }];
    const html = renderToStaticMarkup(
      <LocaleProvider initialLocale="en">
        <ServiceGrid services={legacy} />
        <ConnectedServices services={legacy} query="" />
      </LocaleProvider>,
    );
    assert.equal(html.match(/>2 Active</g)?.length, 2);
    assert.doesNotMatch(html, /<section/);
  });

  it("shows the expired team sign-in separately from the active personal account", () => {
    const accounts = {
      ...empty, active: 1, expired: 1,
      team: { ...empty, expired: 1 }, personal: { ...empty, active: 1 },
    };
    const html = renderToStaticMarkup(
      <LocaleProvider initialLocale="pt-BR">
        <ConnectedServices services={[{ ...gmail, accounts }]} query="" />
      </LocaleProvider>,
    );
    const [team, personal] = html.split("</section>");
    assert.match(team, />Sessão expirada</);
    assert.match(personal, />1 pessoal</);
    assert.doesNotMatch(html, /bg-warning-dot/);
  });
});

describe("Connected integrations", () => {
  const services = [
    gmail,
    { ...gmail, service: "crm", displayName: "Sales", description: "Customer records",
      accounts: { ...empty, expired: 1, team: { ...empty, expired: 1 }, personal: empty } },
    { ...gmail, service: "drive", displayName: "Drive", description: "Storage",
      accounts: { ...empty, reconnecting: 1, team: empty, personal: { ...empty, reconnecting: 1 } } },
  ];
  const render = (query: string) => renderToStaticMarkup(
    <LocaleProvider initialLocale="en"><ConnectedServices services={services} query={query} /></LocaleProvider>,
  );

  it("counts services per section and keeps each card's account states in its own scope", () => {
    const html = render("");
    const [team, personal] = html.split("</section>");
    assert.equal(html.match(/href="\/connector\/gmail"/g)?.length, 2);
    assert.match(team, />Team<\/h2><span[^>]*>2</);
    assert.match(team, />1 Team</);
    assert.match(team, /bg-warning-dot/);
    assert.match(team, />Sign-in expired</);
    assert.doesNotMatch(team, /Drive|3 Personal/);
    assert.match(personal, />Personal<\/h2><span[^>]*>2</);
    assert.match(personal, />3 Personal</);
    assert.match(personal, />Reconnecting</);
    assert.doesNotMatch(personal, /Sales|bg-warning-dot|1 Team/);
  });

  it("filters both groups by name, service or description and hides empty groups", () => {
    assert.equal(render("GmAiL").match(/<section/g)?.length, 2);
    assert.match(render("CRM"), />Team<\/h2><span[^>]*>1</);
    assert.doesNotMatch(render("CRM"), /Personal/);
    assert.match(render("storage"), />Personal<\/h2><span[^>]*>1</);
    assert.doesNotMatch(render("storage"), /Team/);
    assert.match(render("missing"), /No integrations match/);
    assert.doesNotMatch(render("missing"), /<section/);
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
