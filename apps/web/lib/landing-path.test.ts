import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PHASE_TEST } from "next/constants";
import { NextRequest } from "next/server";
import { localePrefix } from "@/i18n/routing";
import { AD_PAGES, adHref, demoBookingUrl, isEasternVisitor, isSolutionPage, legacyLandingPath, PLAYBOOKS_PATH, PRICING_PATH, PRODUCT_OVERVIEW, SLACK_PATH, SOLUTION_PAGES, solutionHref } from "@/lib/landing-path";
import { LOCALES } from "@/lib/locale";
import { proxy } from "@/proxy";

describe("demoBookingUrl", () => {
  it("keeps an HTTPS booking page as given and hides booking for anything else", () => {
    const url = "https://cal.com/example/demo?duration=30";
    assert.equal(demoBookingUrl(url), url);
    for (const value of [undefined, "", "cal.com/example/demo", "http://cal.com/example/demo", "javascript:alert(1)"]) {
      assert.equal(demoBookingUrl(value), undefined, `Rejected link: ${value}`);
    }
  });
});

describe("isEasternVisitor", () => {
  it("draws the line between the two demo hosts at UTC+1 on the visitor's current clock", () => {
    const zone = process.env.TZ;
    try {
      for (const [timeZone, date, eastern] of [
        ["Asia/Shanghai", "2027-01-13", true],
        ["Europe/Berlin", "2027-01-13", true],
        ["Europe/London", "2027-01-13", false],
        ["Europe/London", "2027-07-14", true],
        ["America/Vancouver", "2027-01-13", false],
      ] as const) {
        process.env.TZ = timeZone;
        assert.equal(isEasternVisitor(new Date(`${date}T12:00:00Z`)), eastern, `${timeZone} on ${date}`);
      }
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});

describe("legacyLandingPath", () => {
  it("sends each old language address to its public address", () => {
    assert.equal(legacyLandingPath("/landing/en"), "/");
    assert.equal(legacyLandingPath("/landing/zh"), "/zh");
    assert.equal(legacyLandingPath("/landing/pt-BR"), "/pt-br");
  });

  it("sends the old WhatsApp and Telegram addresses to the localized homepage", () => {
    assert.equal(legacyLandingPath("/landing/en/integrations/whatsapp"), "/");
    assert.equal(legacyLandingPath("/landing/pt-BR/integrations/telegram"), "/pt-br");
    assert.equal(legacyLandingPath("/landing/zh/integrations/whatsapp/"), "/zh");
  });

  it("permanently redirects old Slack links to each language's install page", async () => {
    const { default: nextConfig } = await import("../next.config");
    const config = await nextConfig(PHASE_TEST, { defaultConfig: {} });
    const redirects = await config.redirects?.() ?? [];
    assert.equal(SLACK_PATH, "/slack");
    for (const [locale, prefix] of [["en", ""], ["zh", "/zh"], ["pt-BR", "/pt-br"], ["de", "/de"]]) {
      const redirect = redirects.find((rule) => rule.source === prefix + "/integrations/slack");
      assert.equal(redirect?.destination, prefix + SLACK_PATH);
      assert.equal(redirect?.permanent, true);
      assert.equal(legacyLandingPath(`/landing/${locale}/integrations/slack`), prefix + SLACK_PATH);
    }
  });

  it("leaves other paths alone", () => {
    assert.equal(legacyLandingPath("/landing/fr"), null);
    assert.equal(legacyLandingPath("/landing/en/integrations/discord"), null);
    assert.equal(legacyLandingPath("/landing/en/extra"), null);
    assert.equal(legacyLandingPath("/integrations/whatsapp"), null);
    assert.equal(legacyLandingPath("/"), null);
  });
});

describe("ad pages", () => {
  it("open in every language once their flag is on for everyone, and are not found before", async (t) => {
    t.mock.property(process, "env", { ...process.env, FLAGS: "" });
    const status = async (path: string) => (await proxy(new NextRequest(`http://localhost${path}`))).status;
    const paths = AD_PAGES.flatMap((page) => LOCALES.map((locale) => localePrefix(locale) + adHref(page)));
    assert.equal(paths.length, 12);
    // A visitor has no team, so a list of teams opens nothing.
    for (const [flag, expected] of [["", 404], ["org_beta_1", 404], ["1", 200]] as const) {
      process.env.WAKA_FLAG_PHONE_ONBOARDING = flag;
      for (const path of paths) assert.equal(await status(path), expected, `${path} with "${flag}"`);
      assert.equal(await status(solutionHref("agencies")), 200);
    }
  });
});

describe("Product and Solutions pages", () => {
  it("live under /product and /solutions", () => {
    assert.equal(PRODUCT_OVERVIEW, "/product");
    assert.deepEqual(SOLUTION_PAGES.map(solutionHref), ["/solutions/agencies", "/solutions/ecommerce", "/solutions/small-business"]);
    assert.equal(PLAYBOOKS_PATH, "/playbooks");
    assert.equal(PRICING_PATH, "/pricing");
  });

  it("accept only the pages they are written for", () => {
    assert.ok(SOLUTION_PAGES.every(isSolutionPage));
    assert.equal(isSolutionPage("reports"), false);
    assert.equal(isSolutionPage("__proto__"), false);
    assert.equal(isSolutionPage(undefined), false);
  });
});
