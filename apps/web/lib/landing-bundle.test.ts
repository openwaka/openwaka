import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Keep workbench-only modules out of the initial landing JS. Check static imports from the root layout, root 404
 * and landing pages.
 * Skip import() and next/dynamic, which load on demand, and import type, which adds no runtime code.
 */
const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const ENTRIES = [
  "app/global-not-found.tsx",
  "app/(landing)/[locale]/layout.tsx",
  "app/(landing)/[locale]/page.tsx",
  "app/(landing)/[locale]/product/page.tsx",
  "app/(landing)/[locale]/pricing/page.tsx",
  "app/(landing)/[locale]/experts/page.tsx",
  "app/(landing)/[locale]/slack/page.tsx",
  "app/(landing)/[locale]/teams/page.tsx",
  "app/(landing)/[locale]/integrations/page.tsx",
  "app/(landing)/[locale]/solutions/[page]/page.tsx",
  "app/(landing)/[locale]/for/[page]/page.tsx",
  "app/(landing)/[locale]/playbooks/page.tsx",
  "app/(landing)/[locale]/privacy/page.tsx",
  "app/(landing)/[locale]/terms/page.tsx",
  "app/(landing)/[locale]/support/page.tsx",
  "app/(landing)/[locale]/delete-account/page.tsx",
];

/** The product documentation: its own root layout with Fumadocs UI and app/docs.css. */
const DOCS_ENTRIES = ["app/(product-docs)/[locale]/layout.tsx", "app/(product-docs)/[locale]/docs/page.tsx", "app/(product-docs)/[locale]/docs/[topic]/page.tsx"];

/** Exclude the workbench dictionary, toasts, auth client and Base UI popups from the initial landing bundle. */
const HEAVY = [/^lib\/i18n\.tsx$/, /^components\/ui\/sonner\.tsx$/, /^sonner$/, /^lib\/auth\/client\.ts$/, /^components\/auth-shell\.tsx$/, /^components\/ui\/sheet\.tsx$/];

const IMPORT = /^\s*(?:import|export)\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']/gm;
const STYLESHEET = /\.css$/;

function resolveLocal(fromFile: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? path.join(webDir, spec.slice(2)) : path.resolve(path.dirname(fromFile), spec);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** Trace static imports from the entry point and return repository files relative to apps/web plus external package names. */
function staticGraph(entries: string[]): { files: Set<string>; packages: Set<string>; parents: Map<string, string> } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const parents = new Map<string, string>();
  const queue = entries.map((entry) => path.join(webDir, entry));
  while (queue.length) {
    const file = queue.shift()!;
    const rel = path.relative(webDir, file);
    if (files.has(rel)) continue;
    files.add(rel);
    const source = fs.readFileSync(file, "utf8");
    for (const match of source.matchAll(IMPORT)) {
      const spec = match[1];
      if (STYLESHEET.test(spec)) {
        const sheet = spec.startsWith("@/") ? spec.slice(2) : path.relative(webDir, path.resolve(path.dirname(file), spec));
        files.add(sheet);
        if (!parents.has(sheet)) parents.set(sheet, rel);
      } else if (spec.startsWith("@/") || spec.startsWith(".")) {
        const target = resolveLocal(file, spec);
        assert.ok(target, `${rel} imports ${spec}, which does not resolve`);
        const targetRel = path.relative(webDir, target);
        if (!parents.has(targetRel)) parents.set(targetRel, rel);
        queue.push(target);
      } else {
        packages.add(spec);
        if (!parents.has(spec)) parents.set(spec, rel);
      }
    }
  }
  return { files, packages, parents };
}

function chain(parents: Map<string, string>, node: string): string {
  const steps = [node];
  for (let at = parents.get(node); at; at = parents.get(at)) steps.unshift(at);
  return steps.join(" → ");
}

describe("landing first-load JS", () => {
  it("keeps workbench-only modules out of the landing, the Docs and the root 404", () => {
    const { files, packages, parents } = staticGraph([...ENTRIES, ...DOCS_ENTRIES]);
    // Sanity check that the graph reaches the landing page's client components.
    assert.ok(files.has("components/landing/landing-nav.tsx"));
    assert.ok(files.has("components/landing/home-demo.tsx"));
    assert.ok(files.has("components/landing/product-view.tsx"));
    for (const node of [...files, ...packages]) {
      const pattern = HEAVY.find((heavy) => heavy.test(node));
      assert.equal(pattern, undefined, `landing statically imports ${node}: ${chain(parents, node)}`);
    }
    assert.equal(
      [...packages].some((name) => name.startsWith("@base-ui/") && !name.startsWith("@base-ui/react/button")),
      false,
      `landing statically imports a Base UI overlay: ${[...packages].filter((name) => name.startsWith("@base-ui/")).join(", ")}`,
    );
  });

  it("keeps Fumadocs and its stylesheet on the Docs pages only", () => {
    const landing = staticGraph(ENTRIES);
    assert.ok(landing.files.has("app/globals.css"));
    for (const node of [...landing.files, ...landing.packages]) {
      assert.ok(!/^fumadocs-|^app\/docs\.css$|^next-themes$/.test(node), `a public page statically imports ${node}: ${chain(landing.parents, node)}`);
    }
    const docs = staticGraph(DOCS_ENTRIES);
    assert.ok(docs.files.has("app/docs.css"));
    assert.equal(docs.files.has("app/globals.css"), false, "app/docs.css includes globals.css itself; importing both would ship it twice");
    assert.match(fs.readFileSync(path.join(webDir, "app/docs.css"), "utf8"), /^@import "\.\/globals\.css";$/m);
  });

  it("keeps Product, Solutions, Pricing, Slack and Teams server-rendered without the animated chat sample", () => {
    const { files } = staticGraph(ENTRIES.filter((entry) => /\/(product|solutions|playbooks|pricing|slack|teams)\//.test(entry)));
    assert.equal(files.has("components/landing/home-demo.tsx"), false, "the product pages draw a still WhatsApp sample");
    assert.doesNotMatch(fs.readFileSync(path.join(webDir, "components/landing/product-view.tsx"), "utf8"), /^["']use client["']/);
    assert.doesNotMatch(fs.readFileSync(path.join(webDir, "components/landing/pricing-view.tsx"), "utf8"), /^["']use client["']/);
    assert.doesNotMatch(fs.readFileSync(path.join(webDir, "components/landing/skill-solution-view.tsx"), "utf8"), /^["']use client["']/);
    assert.doesNotMatch(fs.readFileSync(path.join(webDir, "components/landing/playbook-library-view.tsx"), "utf8"), /^["']use client["']/);
    assert.doesNotMatch(fs.readFileSync(path.join(webDir, "components/landing/landing-primitives.tsx"), "utf8"), /^["']use client["']/);
  });

  it("loads the mobile menu on demand", () => {
    const nav = fs.readFileSync(path.join(webDir, "components/landing/landing-nav.tsx"), "utf8");
    assert.match(nav, /dynamic\(\(\) => import\("@\/components\/landing\/mobile-menu"\)/);
  });
});
