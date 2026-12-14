import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isSolutionPage, legacyLandingPath, PLAYBOOKS_PATH, PRICING_PATH, PRODUCT_OVERVIEW, SOLUTION_PAGES, solutionHref } from "@/lib/landing-path";

describe("legacyLandingPath", () => {
  it("sends each old language address to its public address", () => {
    assert.equal(legacyLandingPath("/landing/en"), "/");
    assert.equal(legacyLandingPath("/landing/zh"), "/zh");
    assert.equal(legacyLandingPath("/landing/pt-BR"), "/pt-br");
  });

  it("sends the old chat-app page addresses straight to that language's homepage, where the demo shows each app", () => {
    assert.equal(legacyLandingPath("/landing/en/integrations/whatsapp"), "/");
    assert.equal(legacyLandingPath("/landing/pt-BR/integrations/slack"), "/pt-br");
    assert.equal(legacyLandingPath("/landing/zh/integrations/whatsapp/"), "/zh");
  });

  it("leaves other paths alone", () => {
    assert.equal(legacyLandingPath("/landing/fr"), null);
    assert.equal(legacyLandingPath("/landing/en/integrations/discord"), null);
    assert.equal(legacyLandingPath("/landing/en/extra"), null);
    assert.equal(legacyLandingPath("/integrations/whatsapp"), null);
    assert.equal(legacyLandingPath("/"), null);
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
