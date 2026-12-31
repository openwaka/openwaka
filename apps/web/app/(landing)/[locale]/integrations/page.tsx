import type { Metadata } from "next";
import { INTEGRATION_ROWS } from "@/components/landing/channel-links";
import { Illustration } from "@/components/landing/illustration";
import { TeamExamples } from "@/components/landing/team-examples";
import { docUrl, localizedArticle } from "@/lib/product-docs";
import { IntegrationDirectory } from "@/components/landing/integration-directory";
import { keepWords } from "@/components/landing/keep-words";
import { LandingClosingCta, LandingPageShell } from "@/components/landing/landing-primitives";
import { getLandingMessages } from "@/components/landing/messages";
import { LANDING_FRAME, PRIMARY_BUTTON } from "@/components/landing/palette";
import { publicPageMetadata } from "@/i18n/metadata";
import { CONNECTOR_CATALOG_URL } from "@/lib/landing-path";
import type { Locale } from "@/lib/locale";

type Props = { params: Promise<{ locale: Locale }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  const { landing } = await getLandingMessages();
  return publicPageMetadata({ path: "/integrations", locale, title: `Setall · ${landing.nav.integrations}`, description: landing.integrations.body });
}

export default async function IntegrationsPage({ params }: Props) {
  const { locale } = await params;
  const { landing, product } = await getLandingMessages();
  const copy = landing.integrations;
  return (
    <LandingPageShell locale={locale} path="/integrations">
      <section className={`${LANDING_FRAME} grid items-center gap-8 py-12 md:grid-cols-[1fr_36%] md:py-20`}>
        <div>
          <p className="mb-4 font-semibold text-[#142cc6]">{landing.nav.integrations}</p>
          <h1>{keepWords(copy.title)}</h1>
          <p className="my-6 max-w-[54ch] text-lg">{copy.body}</p>
          <a href="#directory" className={`${PRIMARY_BUTTON} h-12 px-6`}>{copy.search} ↓</a>
        </div>
        <Illustration scene="team" eager className="mx-auto max-md:max-w-60" />
      </section>
      <section className="paper-tint" id="directory">
        <div className={`${LANDING_FRAME} py-14 sm:py-20`}>
          <IntegrationDirectory copy={copy} services={INTEGRATION_ROWS.flat()} all={product.shared.playbooks.library.all} />
          <a href={CONNECTOR_CATALOG_URL} className="mt-8 inline-block font-semibold text-[#142cc6] hover:underline">{copy.all} ↗</a>
        </div>
      </section>
      <section className={`${LANDING_FRAME} grid gap-6 pt-16 md:grid-cols-3`} aria-label={product.shared.menu.resources.docs.menu}>
        {(["connect-your-tools", "connected-accounts", "custom-mcp-servers"] as const).map((id, i) => {
          const article = localizedArticle(id, locale);
          if (!article) return null;
          return (
            <a key={id} href={docUrl(id, locale)} className="border-t border-[#dcd6c9] pt-6 hover:text-[#142cc6]">
              <Illustration scene={i === 0 ? "product" : i === 1 ? "security" : "library"} className="max-w-48" />
              <h2 className="my-4 text-xl font-semibold">{article.title} ↗</h2>
              <p className="text-[#605e57]">{article.summary}</p>
            </a>
          );
        })}
      </section>
      <TeamExamples product={product} action={landing.start} />
      <LandingClosingCta title={landing.cta.title} body={landing.cta.body} start={landing.start} openConsole={landing.openConsole} />
    </LandingPageShell>
  );
}
