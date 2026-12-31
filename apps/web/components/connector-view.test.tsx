import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { LocaleProvider } from "@/lib/i18n";
import { ExpiredAccounts, ServiceGrid } from "./connector-view";

const componentsDir = path.dirname(fileURLToPath(import.meta.url));

const empty = { active: 0, reconnecting: 0, expired: 0 };
const gmail = {
  service: "gmail", displayName: "Gmail", description: "Email inbox", iconUrl: null,
  searchAliases: [], categoryIds: [],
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

describe("accounts that need attention", () => {
  const account = { id: "a1", service: "gmail", displayName: "Gmail", iconUrl: null, label: "Work", scope: "personal" as const, canManage: true, manager: null };
  const render = (locale: "en" | "zh" | "pt-BR" | "de", accounts: Parameters<typeof ExpiredAccounts>[0]["accounts"]) => renderToStaticMarkup(
    <LocaleProvider initialLocale={locale}><ExpiredAccounts accounts={accounts} loading={null} onReconnect={() => {}} /></LocaleProvider>,
  );

  it("says who can reconnect each account and offers the button only to them", () => {
    for (const [who, text, button] of [
      [{}, "Only you can reconnect it", true],
      [{ canManage: false, manager: "Olivia" }, "Olivia can reconnect it", false],
      [{ scope: "team" }, "You or a team admin can reconnect it", true],
      [{ scope: "team", canManage: false, manager: "Olivia" }, "Olivia or a team admin can reconnect it", false],
      [{ scope: "team", canManage: false }, "A team admin can reconnect it", false],
    ] as const) {
      const html = render("en", [{ ...account, ...who }]);
      assert.match(html, />Needs attention</);
      assert.match(html, /href="\/connector\/gmail\/a1"/);
      assert.ok(html.includes(text), text);
      assert.equal(/<button[^>]*>Reconnect</.test(html), button, text);
    }
  });

  it("is translated", () => {
    for (const [locale, title, who] of [
      ["zh", "需要处理", "只有你能重新连接"], ["pt-BR", "Requer atenção", "Só você pode reconectar"], ["de", "Handlungsbedarf", "Nur Sie können es erneut verbinden"],
    ] as const) {
      const html = render(locale, [account]);
      assert.ok(html.includes(title) && html.includes(who), locale);
    }
  });

  it("sits above the tabs, outside the search and category filters", () => {
    const source = fs.readFileSync(path.join(componentsDir, "connector-view.tsx"), "utf8");
    // One layout per page: the catalog, and the preview directory that also lists plugins.
    const layouts = source.split("<Tabs value={tab}").slice(1);
    assert.equal(layouts.length, 2);
    for (const layout of layouts) assert.ok(layout.includes("{attention") && layout.indexOf("{attention") < layout.indexOf("<TabsList"));
  });
});

describe("ConnectorView category list scroll layout", () => {
  it("keeps the category column sticky and bounded by the screen, and scrolls only the list to a selection", () => {
    const source = fs.readFileSync(path.join(componentsDir, "connector-view.tsx"), "utf8");
    assert.match(source, /className="sticky top-6 [^"]*hidden [^"]*@min-\[844px\]:block"/);
    assert.match(source, /data-testid="connector-category-list"/);
    assert.match(source, /max-h-\[calc\(100dvh-280px\)\]/);
    assert.match(source, /overflow-x-hidden overflow-y-auto overscroll-contain/);
    assert.match(source, /min-h-\[36px\] shrink-0/);
    assert.match(source, /from-card via-card\/85 to-transparent/);
    assert.match(source, /el\.scrollTop \+= activeRect\.bottom - elRect\.bottom/);
    assert.doesNotMatch(source, /active\.scrollIntoView/);
  });
});
