import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { getLandingMessages } from "@/components/landing/messages";
import { PricingView } from "@/components/landing/pricing-view";
import { starterOfferValues } from "@/components/landing/starter-offer-copy";
import { localePath, publicPageMetadata } from "@/i18n/metadata";
import { PRICING_PATH } from "@/lib/landing-path";
import { htmlLanguage, type Locale } from "@/lib/locale";
import { SITE_ORIGIN } from "@/lib/site";

/** The public pricing page, prerendered for every language: `/pricing`, `/zh/pricing`, `/pt-br/pricing`. */
export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = (await params).locale as Locale;
  const t = await getTranslations("Meta.pricing");
  const { pricing } = await getLandingMessages();
  const { freeCredits } = starterOfferValues(pricing.plans.free.steps, locale);
  return publicPageMetadata({ path: PRICING_PATH, locale, title: t("title"), description: t("description", { freeCredits }) });
}

export default async function PricingPage({ params }: { params: Promise<{ locale: string }> }) {
  const locale = (await params).locale as Locale;
  const { pricing } = await getLandingMessages();
  // Same FAQ as on the page, as structured data. Escape < so the content cannot close the script early.
  const faq = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    url: `${SITE_ORIGIN}${localePath(PRICING_PATH, locale)}`,
    inLanguage: htmlLanguage(locale),
    mainEntity: pricing.faq.items.map((item) => ({
      "@type": "Question",
      name: item.q,
      acceptedAnswer: { "@type": "Answer", text: item.a },
    })),
  };
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faq).replace(/</g, "\\u003c") }} />
      <PricingView locale={locale} />
    </>
  );
}
