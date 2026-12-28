import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PHASE_TEST } from "next/constants";
import { demoBookingUrl, isEasternVisitor, isSolutionPage, legacyLandingPath, PLAYBOOKS_PATH, PRICING_PATH, PRODUCT_OVERVIEW, SLACK_PATH, SOLUTION_PAGES, solutionHref } from "@/lib/landing-path";
import { COMPILED_SOLUTION_SLUGS, SKILL_SOLUTION_SLUGS, isSkillSolutionPage } from "@/lib/skill-solutions";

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

describe("Solutions pages that left the site", () => {
  it("redirect in every language: the small-business page for good, an unpublished playbook until it returns", async () => {
    const { default: nextConfig } = await import("../next.config");
    const config = await nextConfig(PHASE_TEST, { defaultConfig: {} });
    const redirects = await config.redirects?.() ?? [];
    const unpublished = COMPILED_SOLUTION_SLUGS.filter((slug) => !isSkillSolutionPage(slug));
    assert.deepEqual(unpublished, ["cn-content-research"]);
    for (const prefix of ["", "/zh", "/pt-br", "/de"]) {
      const retired = redirects.find((rule) => rule.source === prefix + "/solutions/small-business");
      assert.equal(retired?.destination, prefix + "/solutions/b2b-lead-finder");
      assert.equal(retired?.permanent, true);
      for (const slug of unpublished) {
        const redirect = redirects.find((rule) => rule.source === `${prefix}/solutions/${slug}`);
        assert.equal(redirect?.destination, prefix + PLAYBOOKS_PATH, `Add ${slug} to retiredSolutionPages in next.config.ts`);
        assert.equal(redirect?.permanent, false);
      }
      // A redirect runs before the page, so one left behind would hide a page that is published again.
      for (const page of [...SOLUTION_PAGES, ...SKILL_SOLUTION_SLUGS]) {
        assert.equal(redirects.some((rule) => rule.source === `${prefix}/solutions/${page}`), false, `Remove ${page} from retiredSolutionPages in next.config.ts`);
      }
    }
  });
});

describe("Product and Solutions pages", () => {
  it("live under /product and /solutions", () => {
    assert.equal(PRODUCT_OVERVIEW, "/product");
    assert.deepEqual(SOLUTION_PAGES.map(solutionHref), ["/solutions/agencies", "/solutions/ecommerce", "/solutions/tech"]);
    assert.equal(PLAYBOOKS_PATH, "/playbooks");
    assert.equal(PRICING_PATH, "/pricing");
  });

  it("accept only the pages they are written for", () => {
    assert.ok(SOLUTION_PAGES.every(isSolutionPage));
    assert.equal(isSolutionPage("reports"), false);
    assert.equal(isSolutionPage("small-business"), false);
    assert.equal(isSolutionPage("__proto__"), false);
    assert.equal(isSolutionPage(undefined), false);
  });
});
