import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { LandingView } from "@/components/landing/landing-view";
import { getLandingMessages } from "@/components/landing/messages";
import { localePath, publicPageMetadata } from "@/i18n/metadata";
import { htmlLanguage, type Locale } from "@/lib/locale";
import { OPENWAKA_SOCIAL_PROFILES, SITE_ORIGIN } from "@/lib/site";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = (await params).locale as Locale;
  const t = await getTranslations("Meta.home");
  return publicPageMetadata({ path: "/", locale, title: t("title"), description: t("description") });
}

export default async function LandingPage({ params }: { params: Promise<{ locale: string }> }) {
  const locale = (await params).locale as Locale;
  const { landing } = await getLandingMessages();
  const t = await getTranslations("Meta.home");
  // The site's name for search results (https://developers.google.com/search/docs/appearance/site-names) and the page's FAQ,
  // the same questions and answers the page shows. Escape < so the content cannot close the script early.
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        "@id": `${SITE_ORIGIN}/#website`,
        name: "Setall",
        url: `${SITE_ORIGIN}/`,
        inLanguage: htmlLanguage(locale),
        description: t("description"),
        about: {
          "@type": "Brand",
          "@id": `${SITE_ORIGIN}/#brand`,
          name: "Setall",
          sameAs: OPENWAKA_SOCIAL_PROFILES.map(({ href }) => href),
        },
        publisher: { "@type": "Organization", name: "AIsa", url: "https://aisa.one" },
      },
      {
        "@type": "FAQPage",
        url: `${SITE_ORIGIN}${localePath("/", locale)}`,
        inLanguage: htmlLanguage(locale),
        mainEntity: landing.faq.items.map((item) => ({
          "@type": "Question",
          name: item.q,
          acceptedAnswer: { "@type": "Answer", text: item.a },
        })),
      },
    ],
  };
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <LandingView locale={locale} />
    </>
  );
}
