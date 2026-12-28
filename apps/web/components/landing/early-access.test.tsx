import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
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
import { LOCALES, type Locale } from "@/lib/locale";
import en from "@/messages/en.json";

const web = path.resolve(import.meta.dirname, "../..");
const root = path.resolve(web, "../..");
const require = createRequire(import.meta.url);
const routes = {
  home: "page", pricing: "pricing/page", product: "product/page", solution: "solutions/[page]/page",
  integrations: "integrations/page", playbooks: "playbooks/page", slack: "slack/page", teams: "teams/page",
  templates: "templates/page", template: "templates/[slug]/page", skill: "solutions/[page]/page",
  privacy: "privacy/page", terms: "terms/page", security: "security/page", support: "support/page", experts: "experts/page",
  docs: "../../(product-docs)/[locale]/layout",
};
const paths = { home: "/", pricing: "/pricing", product: "/product", solution: "/solutions/agencies", integrations: "/integrations", playbooks: "/playbooks", slack: "/slack", teams: "/teams", templates: "/templates", template: "/templates/daily-channel-digest", skill: "/solutions/amazon-category-report", privacy: "/privacy", terms: "/terms", security: "/security", support: "/support", experts: "/experts", docs: "/docs" };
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

async function bundle(baseline: boolean): Promise<Bundle> {
  // Read baseline blobs directly. Never check out, edit or run another worktree.
  const changed = baseline ? execFileSync("git", ["diff", "--name-only", "origin/main", "--", "apps/web"], { cwd: root, encoding: "utf8" }).trim().split("\n") : [];
  const old = new Map<string, string>();
  if (baseline) for (const file of changed) {
    if (!/\.(tsx?|json)$/.test(file)) continue;
    try { old.set(path.join(root, file), execFileSync("git", ["show", `origin/main:${file}`], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })); } catch { /* New files have no baseline blob. */ }
  }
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
      b.onLoad({ filter: /\.(tsx?|json)$/ }, args => {
        const contents = old.get(args.path);
        return contents === undefined ? undefined : { contents, loader: args.path.endsWith(".json") ? "json" : args.path.endsWith(".tsx") ? "tsx" : "ts", resolveDir: path.dirname(args.path) };
      });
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
let snapshots: Record<Route, Record<Locale, string>>;
const snapshotPath = path.join(import.meta.dirname, "early-access-baseline.json");
const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
before(async () => {
  current = await bundle(false);
  // Capture origin/main, never the changed renderer. Frozen fingerprints also run in shallow CI checkouts.
  // To refresh intentionally: UPDATE_LANDING_BASELINE=1 pnpm exec tsx --test components/landing/early-access.test.tsx
  if (process.env.UPDATE_LANDING_BASELINE === "1") {
    const baseline = await bundle(true);
    const captured = Object.fromEntries(Object.keys(routes).map(route => [route, {}])) as Record<Route, Record<Locale, string>>;
    // Server translation state is shared by each render; do not parallelize locales or routes.
    for (const route of Object.keys(routes) as Route[]) for (const locale of LOCALES) {
      captured[route][locale] = fingerprint([await baseline.render(route, locale, false), await baseline.metadata(route, locale, false)]);
    }
    writeFileSync(snapshotPath, JSON.stringify(captured, null, 2) + "\n");
  }
  snapshots = JSON.parse(readFileSync(snapshotPath, "utf8"));
});

for (const route of Object.keys(routes) as Route[]) {
  test(`${route}: default markup and metadata match the origin/main snapshot in every language`, async () => {
    for (const locale of LOCALES) {
      assert.equal(fingerprint([await current.render(route, locale, false), await current.metadata(route, locale, false)]), snapshots[route][locale], `${locale} ${route}`);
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
      assert.ok(!hrefs.some(h => /\/login\?|\/checkout|\/api\/slack/.test(h)), `${locale} ${route}: bypass`);
      if (route !== "docs") assert.ok(hrefs.includes("/login"), "Sign in remains");
      assert.equal(html.includes('class="access-banner"'), route !== "home");
    }
  });
}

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
  }
});
