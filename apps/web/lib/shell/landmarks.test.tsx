import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { renderToStaticMarkup } from "react-dom/server";

import { AppearanceProvider } from "@/components/appearance";
import { SettingsNav, Shell } from "@/components/shell";
import { SidebarProvider } from "@/components/ui/sidebar";
import { useWorkbenchOrg, WorkbenchOrgContext } from "@/components/workbench-state";
import { parseAppearance, type Appearance } from "@/lib/appearance";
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

  /** The sidebar's links on this page: where each leads, and which one is open. `parts` also has the lines between them (—) and the buttons that open a dialog. */
  function sidebar(pathname: string, sidebar: Appearance["sidebar"] = "narrow", flags: { goalsHint?: boolean; activityHint?: boolean; unifiedGoalsHint?: boolean } = { goalsHint: true, activityHint: true }) {
    const html = renderToStaticMarkup(
      <AppRouterContext.Provider value={{} as AppRouterInstance}>
        <PathnameContext.Provider value={pathname}>
          <AppearanceProvider initial={{ ...parseAppearance(undefined), sidebar }}>
            <LocaleProvider initialLocale="de">
              <Shell {...flags}>
                <p>page</p>
              </Shell>
            </LocaleProvider>
          </AppearanceProvider>
        </PathnameContext.Provider>
      </AppRouterContext.Provider>,
    );
    const links = [...html.matchAll(/<a\b[^>]*href="(\/[a-z]+(?:\?new)?)"[^>]*>.*?<\/a>/g)];
    const parts = [...html.matchAll(/data-sidebar="separator"|<a\b[^>]*href="(\/[a-z]+)"|<button\b[^>]*aria-haspopup="dialog"[^>]*>.*?<span>([^<]+)<\/span>/g)].map(([, href, name]) => href ?? name ?? "—");
    return { html, parts, hrefs: links.map(([, href]) => href), open: links.filter(([link]) => link.includes('aria-current="page"')).map(([, href]) => href) };
  }

  it("marks the pages whose name is in the bar of a phone, so that they leave out their own title there", () => {
    for (const path of ["/activity", "/goals", "/reminders", "/files", "/skills", "/team", "/account"]) assert.match(sidebar(path).html, /data-titled="true"/, path);
    for (const path of ["/chat", "/goals/new", "/skills/weekly-report", "/connector/gmail", "/setup"]) assert.doesNotMatch(sidebar(path).html, /data-titled/, path);
  });

  it("keeps the same navigation on every page by default, with the settings beside it", () => {
    const pages = ["/chat", "/activity", "/goals", "/channels", "/reminders", "/connector", "/pages", "/files", "/skills"];
    const { html, hrefs, open } = sidebar("/connector");
    assert.deepEqual(hrefs.slice(0, 9), pages);
    assert.deepEqual(open, ["/connector"]);
    assert.doesNotMatch(html, /<h2[^>]*>Zuletzt/, "the conversations have no room here");
    const settings = sidebar("/members");
    assert.deepEqual(settings.hrefs.slice(0, 9), pages);
    assert.ok(settings.open.includes("/members"));
  });

  it("lists the pages in the wide sidebar, with a new conversation beside Chat", () => {
    const { html, hrefs, open } = sidebar("/connector", "wide");
    assert.deepEqual(hrefs.slice(0, 10), ["/chat", "/chat?new", "/activity", "/goals", "/channels", "/reminders", "/connector", "/pages", "/files", "/skills"]);
    assert.deepEqual(open, ["/connector"]);
    assert.match(html, /Automatisierungen/);
    assert.match(html, /<h2[^>]*>Zuletzt<\/h2>/);
  });

  it("has the same line below the daily pages in the narrow and in the wide sidebar, whatever is hidden", () => {
    const setUp = ["/channels", "/reminders", "/connector", "/pages", "/files", "/skills"];
    for (const [flags, daily, others] of [
      [{ goalsHint: true, activityHint: true }, ["/chat", "/activity", "/goals"], setUp],
      [{ activityHint: true }, ["/chat", "/activity"], setUp],
      [{}, ["/chat"], setUp],
      [{ goalsHint: true, unifiedGoalsHint: true }, ["/chat", "/goals"], setUp.filter((href) => href !== "/reminders")],
    ] as const) {
      const pages = [...daily, "—", ...others];
      for (const form of ["wide", "narrow", "icons"] as const) {
        const { parts } = sidebar("/connector", form, flags);
        assert.deepEqual(parts.slice(0, pages.length), pages, form);
        assert.equal(parts.filter((part) => part === "—").length, form === "wide" ? 1 : 2, "nowhere else, except above the items that open the conversations");
      }
      // Nobody is signed in here, so nothing is archived.
      assert.deepEqual(sidebar("/connector", "narrow", flags).parts.slice(pages.length, pages.length + 2), ["—", "Zuletzt"]);
    }
  });

  it("shows the settings in place of the navigation in the wide sidebar, with a way back", () => {
    const { hrefs, open } = sidebar("/members", "wide");
    assert.deepEqual(hrefs.slice(0, 4), ["/chat", "/team", "/members", "/account"]);
    assert.ok(!hrefs.includes("/goals"));
    assert.ok(open.includes("/members"));
  });

  it("keeps the navigation beside the settings with icons only, with full names for screen readers", () => {
    const { html, hrefs, open } = sidebar("/members", "icons");
    assert.deepEqual(hrefs.slice(0, 9), ["/chat", "/activity", "/goals", "/channels", "/reminders", "/connector", "/pages", "/files", "/skills"]);
    assert.match(html, /<span class="sr-only">Automatisierungen<\/span>/);
    assert.deepEqual(open, ["/account", "/members"]);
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
