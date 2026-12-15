import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PricingTierPicker, type PricingTierOption } from "@/components/landing/pricing-tier-picker";
import { DEFAULT_TEAM_TIER_ID, TEAM_TIERS } from "@/components/landing/pricing-copy";

const OPTIONS: PricingTierOption[] = TEAM_TIERS.map((tier) => {
  const price = `$${tier.priceUsd}`;
  const credits = tier.credits.toLocaleString("en-US");
  return {
    id: tier.id,
    price,
    perMonth: "/mo",
    creditsPerMonth: `${credits} credits / month`,
    creditsShort: `${credits} credits`,
    ctaStart: `Start Team · ${price}/mo`,
    ctaSignedIn: `Open Billing · ${price}/mo`,
  };
});

describe("PricingTierPicker", () => {
  it("defaults to the $50/mo (40,000 credits) tier with accessible radiogroup semantics and a /billing login link", () => {
    const html = renderToStaticMarkup(
      <PricingTierPicker label="Choose monthly Team plan tier" options={OPTIONS} defaultTier={DEFAULT_TEAM_TIER_ID} />,
    );

    assert.match(html, /role="radiogroup"/);
    assert.match(html, /aria-label="Choose monthly Team plan tier"/);

    const radios = html.match(/role="radio"/g) ?? [];
    assert.equal(radios.length, 5);

    const checked = html.match(/aria-checked="true"/g) ?? [];
    assert.equal(checked.length, 1);

    const tabStops = html.match(/tabIndex="0"|tabindex="0"/g) ?? [];
    assert.equal(tabStops.length, 1);

    assert.match(html, /40,000 credits \/ month/);
    assert.match(html, /href="\/login\?next=%2Fbilling%3Ftier%3D40k"/);
    assert.match(html, /Start Team · \$50\/mo/);
  });

  it("supports an explicit initial tier selection", () => {
    const html = renderToStaticMarkup(
      <PricingTierPicker label="Choose monthly Team plan tier" options={OPTIONS} defaultTier="200k" />,
    );

    assert.match(html, /href="\/login\?next=%2Fbilling%3Ftier%3D200k"/);
    assert.match(html, /200,000 credits \/ month/);
    assert.match(html, /Start Team · \$250\/mo/);
  });
});
