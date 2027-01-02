import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { before, test } from "node:test";
import { build } from "esbuild";
import { cloneElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EARLY_ACCESS_COPY } from "./early-access-copy";
import { earlyAccessMessages } from "./early-access-messages";
import { EarlyAccessProvider } from "./early-access";
import { EntryLink } from "./entry-link";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { DELETE_ACCOUNT_SECTION, loginHref } from "@/lib/auth/post-auth-destination";
import { LOCALES, type Locale } from "@/lib/locale";
import en from "@/messages/en.json";

const web = path.resolve(import.meta.dirname, "../..");
const require = createRequire(import.meta.url);
const routes = {
  home: "page", pricing: "pricing/page", product: "product/page", solution: "solutions/[page]/page",
  integrations: "integrations/page", playbooks: "playbooks/page", slack: "slack/page", teams: "teams/page",
  templates: "templates/page", template: "templates/[slug]/page", skill: "solutions/[page]/page",
  privacy: "privacy/page", terms: "terms/page", security: "security/page", support: "support/page", deletion: "delete-account/page", experts: "experts/page", ad: "for/[page]/page",
  docs: "../../(product-docs)/[locale]/layout",
};
const paths = { home: "/", pricing: "/pricing", product: "/product", solution: "/solutions/agencies", integrations: "/integrations", playbooks: "/playbooks", slack: "/slack", teams: "/teams", templates: "/templates", template: "/templates/daily-channel-digest", skill: "/solutions/amazon-category-report", privacy: "/privacy", terms: "/terms", security: "/security", support: "/support", deletion: "/delete-account", experts: "/experts", ad: "/for/agencies", docs: "/docs" };
type Route = keyof typeof routes;
type Bundle = { render: (route: Route, locale: Locale, enabled: boolean) => Promise<string>; metadata: (route: Route, locale: Locale, enabled: boolean) => Promise<unknown> };

/** Await server components before React DOM renders the client boundaries, without an HTTP server or database. */
async function resolveServer(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map(resolveServer));
  if (!isValidElement<{ children?: ReactNode }>(node)) return node;
  if (typeof node.type === "function" && node.type.constructor.name === "AsyncFunction") {
    return resolveServer(await (node.type as (props: unknown) => Promise<ReactNode>)(node.props));
  }
  if (node.props.children !== undefined) return cloneElement(node, {}, await resolveServer(node.props.children));
  return node;
}

async function bundle(): Promise<Bundle> {
  const result = await build({
    stdin: { contents: `
      import React from 'react';
      import { NextIntlClientProvider } from 'next-intl';
      import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
      import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
      import { EarlyAccessProvider } from '@/components/landing/early-access';
      import { EARLY_ACCESS_COPY } from '@/components/landing/early-access-copy';
      import { earlyAccessMessages } from '@/components/landing/early-access-messages';
      ${LOCALES.map((l, i) => `import m${i} from '@/messages/${l}.json';`).join("\n")}
      ${Object.entries(routes).map(([name, route]) => `import * as ${name} from '@/app/(landing)/[locale]/${route}';`).join("\n")}
      const routes = {${Object.keys(routes).join(",")}};
      const messages = {${LOCALES.map((l, i) => `${JSON.stringify(l)}:m${i}`).join(",")}};
      export const state = {locale:'en', messages:messages.en};
      export function prepare(locale, enabled) {
        state.locale = locale;
        state.messages = earlyAccessMessages(messages[locale], locale, enabled ? {WAKA_EARLY_ACCESS_SINCE:'2020-01-01'} : {});
      }
      export async function tree(route, locale, enabled, pathname) {
        prepare(locale, enabled);
        const page = await routes[route].default({params:Promise.resolve({locale,page:route==='skill'?'amazon-category-report':'agencies',slug:'daily-channel-digest'}),searchParams:Promise.resolve({})});
        return React.createElement(AppRouterContext.Provider,{value:{replace(){},push(){},prefetch(){}}},
          React.createElement(PathnameContext.Provider,{value:pathname},
            React.createElement(NextIntlClientProvider,{locale,messages:null},
              React.createElement(EarlyAccessProvider,{value:enabled?{locale,copy:EARLY_ACCESS_COPY[locale]}:null},page))));
      }
      export async function metadata(route,locale,enabled) {
        prepare(locale,enabled);
        return routes[route].generateMetadata?.({params:Promise.resolve({locale,page:route==='skill'?'amazon-category-report':'agencies',slug:'daily-channel-digest'})}) ?? routes[route].metadata;
      }
    `, resolveDir: web, loader: "tsx" },
    bundle: true, platform: "node", format: "cjs", packages: "external", write: false,
    define: { "process.env": "globalThis.__landingEnv" },
    tsconfig: path.join(web, "tsconfig.json"), loader: { ".css": "empty" }, logLevel: "silent",
    plugins: [{ name: "server-render-fixture", setup(b) {
      b.onResolve({ filter: /^next\/font\/local$/ }, () => ({ path: "font", namespace: "fixture-font" }));
      b.onLoad({ filter: /.*/, namespace: "fixture-font" }, () => ({ contents: 'export default function(){return {variable:"--font-sans"}}' }));
      // Public template rendering must not enter the signed-in installation flow or connect to a database.
      b.onResolve({ filter: /^@\/lib\/api\/me-context$/ }, () => ({ path: "auth", namespace: "fixture-auth" }));
      b.onLoad({ filter: /.*/, namespace: "fixture-auth" }, () => ({ contents: 'export function resolveMeContext(){throw new Error("Unexpected authenticated installation")}' }));
      b.onResolve({ filter: /^next-intl\/server$/ }, () => ({ path: "intl", namespace: "fixture" }));
      b.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: `
        import {createTranslator} from 'next-intl';
        export async function getLocale(){return globalThis.__landingState.locale}
        export async function getMessages(){return globalThis.__landingState.messages}
        export async function getTranslations(namespace){return createTranslator({...globalThis.__landingState, namespace})}
      `, resolveDir: web }));
    } }],
  });
  const mod = { exports: {} as { state: unknown; tree: (route: Route, locale: Locale, enabled: boolean, pathname: string) => Promise<ReactNode>; metadata: Bundle["metadata"] } };
  Object.assign(globalThis, { __landingEnv: { NODE_ENV: "test" } });
  new Function("require", "module", "exports", "__dirname", result.outputFiles[0].text)(require, mod, mod.exports, web);
  const set = (enabled: boolean) => {
    Object.assign(globalThis, { __landingState: mod.exports.state, __landingEnv: { NODE_ENV: "test", ...(enabled && { WAKA_EARLY_ACCESS_SINCE: "2020-01-01" }) } });
  };
  return {
    async render(route, locale, enabled) {
      set(enabled);
      const prefix = locale === "en" ? "" : `/${locale.toLowerCase()}`;
      return renderToStaticMarkup(await resolveServer(await mod.exports.tree(route, locale, enabled, prefix + paths[route])));
    },
    async metadata(route, locale, enabled) { set(enabled); return mod.exports.metadata(route, locale, enabled); },
  };
}

let current: Bundle;
before(async () => {
  current = await bundle();
});

for (const route of Object.keys(routes) as Route[]) {
  test(`${route}: default pages have no application links or early-access markup in every language`, async () => {
    for (const locale of LOCALES) {
      const html = await current.render(route, locale, false);
      assert.doesNotMatch(html, /href="[^"]*\/apply(?:\?|"|\/)/, `${locale} ${route}: application link`);
      assert.doesNotMatch(html, /class="[^"]*\baccess-[\w-]+/, `${locale} ${route}: early-access markup`);
    }
  });
  test(`${route}: applications replace anonymous account entry in every language`, async () => {
    for (const locale of LOCALES) {
      const html = await current.render(route, locale, true);
      const base = JSON.parse(readFileSync(path.join(web, `messages/${locale}.json`), "utf8")) as typeof en;
      assert.ok(!html.includes(`>${base.Landing.start}<`), `${locale} ${route}: old free entry`);
      for (const old of [base.Landing.cta.body, base.Product.shared.steps.items[0].h, base.Product.shared.cta.body]) {
        assert.ok(!html.includes(renderToStaticMarkup(<>{old}</>)), `${locale} ${route}: old free entry: ${old}`);
      }
      for (const anchor of html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
        if (anchor[2].replace(/<[^>]*>/g, "").replace(/ →$/, "").trim() === base.Slack.add) {
          assert.match(anchor[1], /\/apply\?from=/, "Anonymous Add to Slack goes to the form");
        }
      }
      const prefix = locale === "en" ? "" : `/${locale.toLowerCase()}`;
      const source = paths[route].slice(1).replaceAll("/", "-") || "home";
      const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map(m => m[1]);
      assert.ok(hrefs.includes(`${prefix}/apply?from=${source}`), `${locale} ${route}: application link`);
      for (const href of hrefs.filter(h => /\/apply(?:\?|$)/.test(h))) assert.equal(href, `${prefix}/apply?from=${source}`);
      // Whoever deletes an account has one already.
      assert.ok(!hrefs.some(h => h !== loginHref(DELETE_ACCOUNT_SECTION) && /\/login\?|\/checkout|\/api\/slack/.test(h)), `${locale} ${route}: bypass`);
      // An ad's page has no navigation. The form it leads to links to sign-in.
      if (route !== "docs" && route !== "ad") assert.ok(hrefs.includes("/login"), "Sign in remains");
      assert.equal(html.includes('class="access-banner"'), route !== "home" && route !== "ad");
    }
  });
}

test("the homepage shows Setall and the Slack review pages explain its current app name", async () => {
  for (const locale of LOCALES) {
    const messages = JSON.parse(readFileSync(path.join(web, `messages/${locale}.json`), "utf8")) as typeof en;
    for (const enabled of [false, true]) {
      const home = await current.render("home", locale, enabled);
      assert.ok(home.includes("Setall"), locale);
      assert.doesNotMatch(home, /\b(?:Open)?Waka\b/, locale);
      for (const route of ["slack", "privacy", "support"] as const) {
        const html = await current.render(route, locale, enabled);
        assert.ok(html.includes(messages.Slack.nameNote), `${locale} ${route}: missing Slack name note`);
      }
    }
  }
});

test("application sources agree for prerendered and public language paths", () => {
  for (const locale of LOCALES) for (const page of ["/", "/solutions/agencies", "/docs/getting-started"]) {
    const prefix = locale === "en" ? "" : `/${locale.toLowerCase()}`;
    const render = (pathname: string) => renderToStaticMarkup(
      <PathnameContext value={pathname}>
        <EarlyAccessProvider value={{ locale, copy: EARLY_ACCESS_COPY[locale] }}>
          <EntryLink placement="hero" className="" start="Start free" />
        </EarlyAccessProvider>
      </PathnameContext>,
    );
    assert.equal(render(`/${locale}${page}`), render(`${prefix}${page}`));
  }
});

test("all translations explain eligibility, and credit counts use the configured conversion", () => {
  for (const locale of LOCALES) {
    assert.deepEqual(Object.keys(EARLY_ACCESS_COPY[locale]), Object.keys(EARLY_ACCESS_COPY.en));
    assert.ok(Object.values(EARLY_ACCESS_COPY[locale]).every(s => s.trim()));
    const base = JSON.parse(readFileSync(path.join(web, `messages/${locale}.json`), "utf8")) as typeof en;
    assert.equal(earlyAccessMessages(base, locale, { NODE_ENV: "test" }), base);
    assert.equal(earlyAccessMessages(base, locale, { NODE_ENV: "test", WAKA_EARLY_ACCESS_SINCE: "2020-01-01", WAKA_EARLY_ACCESS_OPEN: "1" }), base);
    const m = earlyAccessMessages(base, locale, { NODE_ENV: "test", WAKA_EARLY_ACCESS_SINCE: "2020-01-01", WAKA_CREDIT_USD: "0.01" });
    assert.ok(m.Pricing.plans.free.cadence.includes(new Intl.NumberFormat(locale).format(20_000)));
    assert.equal(m.Landing.steps.items[1].body, EARLY_ACCESS_COPY[locale].approvedBody);
    assert.equal(m.Landing.faq.items.at(-1)?.a, EARLY_ACCESS_COPY[locale].rewardAnswer);
    const hosted = earlyAccessMessages(base, locale, { NODE_ENV: "test", WAKA_EARLY_ACCESS_SINCE: "2020-01-01", WAKA_CREDIT_USD: "0.00125" });
    assert.ok(hosted.Pricing.plans.free.cadence.includes(new Intl.NumberFormat(locale).format(160_000)));
  }
});

test("positional early-access replacements still address the intended English questions and feature", () => {
  assert.equal(en.Landing.faq.items[0].q, "How do we get started with Setall?");
  assert.equal(en.Product.overview.faq[5].q, "What does it cost?");
  assert.equal(en.Pricing.faq.items[2].q, "Do I pay per team member?");
  assert.equal(en.Pricing.plans.free.features[0], "For the first team you create: {freeSteps}. They never expire.");
  assert.equal(en.Product.shared.steps.items[0].h, "Create a free account");
});

test("pricing metadata describes the early-access offer", async () => {
  for (const locale of LOCALES) {
    const metadata = await current.metadata("pricing", locale, true) as { description: string };
    assert.equal(metadata.description, EARLY_ACCESS_COPY[locale].pricingBody);
  }
});

test("banner and ticket use each language’s punctuation", async () => {
  const expected = {
    en: "in credits, upon approval",
    zh: "使用额度，审核通过后领取",
    "pt-BR": "em créditos, após aprovação",
    de: "Guthaben, nach Zusage",
  };
  for (const locale of LOCALES) {
    const html = await current.render("pricing", locale, true);
    const banner = html.match(/class="access-banner"[^>]*>([\s\S]*?)<\/a>/)?.[1];
    const ticket = html.match(/class="access-ticket"[^>]*>([\s\S]*?)<\/a>/)?.[1];
    assert.ok(banner?.replace(/<[^>]*>/g, "").includes(expected[locale]));
    const ticketText = ticket?.replace(/<br\/>/g, locale === "zh" ? "" : " ").replace(/<[^>]*>/g, "");
    assert.ok(ticketText?.includes(expected[locale]));
  }
});
