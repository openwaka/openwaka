import { getLocale, getMessages } from "next-intl/server";
import type { ChannelId, LandingCopy } from "@/components/landing/copy";
import type { PricingCopy } from "@/components/landing/pricing-copy";
import type { ProductMessages } from "@/components/landing/product-copy";
import { fillStarterOffer } from "@/components/landing/starter-offer-copy";
import type { Locale } from "@/lib/locale";

/**
 * The public pages' copy in the page's language: `Landing`, `Channels` (chat-app names), `Product` and `Pricing` from
 * messages/<locale>.json, which next-intl loads for the `[locale]` root segment (i18n/request.ts). JSON cannot carry the
 * copy types' literal unions (a demo message's `kind`), so lib/landing-copy.test.ts checks that every language has the
 * English structure. The Pricing copy's starter figures come from this deployment's settings (starter-offer-copy.ts).
 */
export async function getLandingMessages(): Promise<{
  landing: LandingCopy;
  product: ProductMessages;
  pricing: PricingCopy;
  names: Record<ChannelId, string>;
}> {
  const [{ Landing, Channels, Product, Pricing }, locale] = await Promise.all([getMessages(), getLocale()]);
  return {
    landing: Landing as unknown as LandingCopy,
    product: Product as unknown as ProductMessages,
    pricing: fillStarterOffer(Pricing as unknown as PricingCopy, locale as Locale),
    names: (Channels as unknown as { names: Record<ChannelId, string> }).names,
  };
}
