import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { renderToStaticMarkup } from "react-dom/server";

import { SettingsNav, Shell } from "@/components/shell";
import { SidebarProvider } from "@/components/ui/sidebar";
import { useWorkbenchOrg, WorkbenchOrgContext } from "@/components/workbench-state";
import { LocaleProvider } from "@/lib/i18n";

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../app");

function read(rel: string) {
  return fs.readFileSync(path.join(appDir, rel), "utf8");
}

function count(html: string, pattern: RegExp) {
  return html.match(pattern)?.length ?? 0;
}

describe("app shell landmarks", () => {
  it("keeps a single shell outside the org remount", () => {
    // Each route group has its own root layout; they share the document in components/root-document.tsx.
    const html = fs.readFileSync(path.resolve(appDir, "../components/root-document.tsx"), "utf8");
    const root = read("(app)/layout.tsx");
    const workbench = read("(app)/(workbench)/layout.tsx");
    const landing = read("(landing)/[locale]/layout.tsx");
    const missing = read("global-not-found.tsx");
    const shell = fs.readFileSync(path.resolve(appDir, "../components/shell.tsx"), "utf8");

    // The shared document and the public pages' layout stay static: no shell, no cookies or request headers, so the
    // public pages prerender.
    assert.equal(count(html, /<Shell\b/g), 0);
    assert.equal(/resolveRequestLocale|next\/headers/.test(html), false);
    assert.equal(/resolveRequestLocale|next\/headers/.test(landing), false);
    assert.equal(count(landing, /<Shell\b/g), 0);
    assert.equal(count(root, /<Shell\b/g), 1);
    assert.equal(root.includes("WorkbenchState"), false);
    assert.equal(count(workbench, /<Shell\b/g), 0);
    assert.match(workbench, /<WorkbenchState>/);
    assert.equal(count(missing, /<Shell\b/g), 0);
    assert.equal(count(shell, /<main\b/g), 0);
  });

  it("renders one main landmark and one sidebar", () => {
    const html = renderToStaticMarkup(
      <AppRouterContext.Provider value={{} as AppRouterInstance}>
        <LocaleProvider initialLocale="en">
          <Shell>
            <p>page</p>
          </Shell>
        </LocaleProvider>
      </AppRouterContext.Provider>,
    );
    assert.equal(count(html, /<main\b/g), 1);
    assert.match(html, /<main[^>]*data-slot="sidebar-inset"/);
    assert.equal(count(html, /data-slot="sidebar-wrapper"/g), 1);
    assert.equal(count(html, /data-sidebar="sidebar"/g), 1);
    assert.equal(count(html, /href="\/reminders"/g), 1);
  });

  it("hides Automations from the sidebar and highlights Goals on /reminders when unifiedGoals is on", () => {
    const html = renderToStaticMarkup(
      <AppRouterContext.Provider value={{} as AppRouterInstance}>
        <PathnameContext.Provider value="/reminders">
          <LocaleProvider initialLocale="en">
            <Shell goalsHint unifiedGoalsHint>
              <p>page</p>
            </Shell>
          </LocaleProvider>
        </PathnameContext.Provider>
      </AppRouterContext.Provider>,
    );
    assert.equal(count(html, /href="\/reminders"/g), 0);
    assert.match(html, /<a\b[^>]*aria-current="page"[^>]*href="\/goals"/);
  });

  it("keeps the main navigation on a settings page, with full names for screen readers", () => {
    const html = renderToStaticMarkup(
      <AppRouterContext.Provider value={{} as AppRouterInstance}>
        <PathnameContext.Provider value="/members">
          <LocaleProvider initialLocale="de">
            <Shell goalsHint activityHint>
              <p>page</p>
            </Shell>
          </LocaleProvider>
        </PathnameContext.Provider>
      </AppRouterContext.Provider>,
    );
    const links = [...html.matchAll(/<a\b[^>]*href="(\/[a-z]+)"[^>]*>.*?<\/a>/g)];
    assert.deepEqual(links.slice(0, 9).map(([, href]) => href), ["/chat", "/activity", "/goals", "/pages", "/files", "/channels", "/reminders", "/connector", "/skills"]);
    assert.match(links[6][0], /<span aria-hidden="true">Abläufe<\/span><span class="sr-only">Automatisierungen<\/span>/);
    assert.deepEqual(links.filter(([link]) => link.includes('aria-current="page"')).map(([, href]) => href), ["/account", "/members"]);
  });

  it("locks Members in the settings list until setup's required steps are done", () => {
    function Settings({ setupRequired }: { setupRequired: boolean }) {
      return (
        <WorkbenchOrgContext.Provider value={{ ...useWorkbenchOrg(), setupRequired }}>
          <SettingsNav pathname="/team" />
        </WorkbenchOrgContext.Provider>
      );
    }
    const hrefs = (setupRequired: boolean) => {
      const html = renderToStaticMarkup(<LocaleProvider initialLocale="en"><SidebarProvider><Settings setupRequired={setupRequired} /></SidebarProvider></LocaleProvider>);
      return [...html.matchAll(/<a\b[^>]*href="(\/[a-z]+)"[^>]*>.*?<\/a>/g)].map(([link, href]) => link.includes('aria-label="Opens after setup"') ? `${href} locked` : href);
    };
    assert.deepEqual(hrefs(true), ["/team", "/setup locked", "/billing", "/account"]);
    assert.deepEqual(hrefs(false), ["/team", "/members", "/billing", "/account"]);
  });
});
