import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isMetaPixelExcludedUrl, metaPixelId, metaPixelInitScript, metaPixelNoScriptUrl } from "./meta-pixel";

describe("metaPixelId", () => {
  it("accepts trimmed numeric pixel IDs", () => {
    assert.equal(metaPixelId("123456789012345"), "123456789012345");
    assert.equal(metaPixelId("  1234567890123456  "), "1234567890123456");
  });

  it("rejects empty, short, non-numeric, or script-injection values", () => {
    for (const invalid of [
      undefined,
      "",
      "   ",
      "1234",
      "123456789012345678901",
      "pixel_12345",
      "123456789');alert(1);//",
      "<script>alert(1)</script>",
    ]) {
      assert.equal(metaPixelId(invalid), null, `expected ${JSON.stringify(invalid)} to be rejected`);
    }
  });
});

describe("isMetaPixelExcludedUrl", () => {
  it("allows marketing, product docs, auth, and console pages", () => {
    for (const [pathname, search] of [
      ["/", ""],
      ["/pt-br/pricing", "?utm_source=meta&fbclid=abc123"],
      ["/zh/solutions/agencies", ""],
      ["/docs/getting-started", ""],
      ["/login", "?next=%2Fchannels"],
      ["/sign-up", ""],
      ["/billing", ""],
      ["/connector", ""],
      ["/pricing", ""],
    ]) {
      assert.equal(isMetaPixelExcludedUrl(pathname, search), false, `${pathname}${search}`);
    }
  });

  it("excludes secret token-bearing, document, and OAuth callback URLs", () => {
    for (const [pathname, search] of [
      ["/invite/inv_secret_123", ""],
      ["/join/tok_secret_456", ""],
      ["/connect/sealed_token", ""],
      ["/p/550e8400-e29b-41d4-a716-446655440000", ""],
      ["/p/550e8400-e29b-41d4-a716-446655440000/raw", ""],
      ["/connector/callback", "?code=abc&state=xyz"],
      ["/login", "?next=%2Fconnect%2Fsealed_token"],
      ["/login", "?foo=1&next=/invite/inv_secret_123"],
      ["/login", "?next=%2Fjoin%2Ftok_secret_456"],
      ["/login", "?next=%2Fconnector%2Fcallback%3Fcode%3D1"],
      ["/login", "?next=%2Fp%2Fdoc_123"],
    ]) {
      assert.equal(isMetaPixelExcludedUrl(pathname, search), true, `${pathname}${search}`);
    }
  });
});

describe("metaPixelInitScript and metaPixelNoScriptUrl", () => {
  it("renders the official fbevents loader and PageView with runtime exclusion guard", () => {
    const script = metaPixelInitScript("123456789012345");
    assert.match(script, /https:\/\/connect\.facebook\.net\/en_US\/fbevents\.js/);
    assert.match(script, /fbq\('init','123456789012345'\);fbq\('track','PageView'\);/);
    assert.match(script, /location\.pathname/);
    assert.match(script, /location\.search/);
    assert.equal(
      metaPixelNoScriptUrl("123456789012345"),
      "https://www.facebook.com/tr?id=123456789012345&ev=PageView&noscript=1",
    );
  });

  it("throws when passed an invalid pixel ID", () => {
    assert.throws(() => metaPixelInitScript("bad');alert(1)//"), /Invalid Meta Pixel ID/);
    assert.throws(() => metaPixelNoScriptUrl("not-numeric"), /Invalid Meta Pixel ID/);
  });
});
