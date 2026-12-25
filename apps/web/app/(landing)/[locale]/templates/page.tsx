import { TemplateBrowser } from "@/components/automation-templates";
import { keepWords } from "@/components/landing/keep-words";
import { LANDING_FRAME, LandingPageShell } from "@/components/landing/landing-primitives";
import { localePath, publicPageMetadata } from "@/i18n/metadata";
import { templateCopy } from "@/lib/automation-template-copy";
import { listAutomationTemplates } from "@/lib/automation-templates";
import type { Locale } from "@/lib/locale";

type Props = { params: Promise<{ locale: Locale }> };

export async function generateMetadata({ params }: Props) {
  const { locale } = await params;
  const copy = templateCopy[locale];
  return publicPageMetadata({ path: "/templates", locale, title: copy.heading, description: copy.intro });
}

export default async function TemplatesPage({ params }: Props) {
  const { locale } = await params;
  const copy = templateCopy[locale];
  return (
    <LandingPageShell path="/templates" locale={locale}>
      <section className={LANDING_FRAME + " space-y-9 py-12 sm:py-16"}>
        <div>
          <h1 className="[overflow-wrap:anywhere]">{keepWords(copy.heading)}</h1>
          <p className="mt-4 max-w-[62ch] text-lg text-pretty">{copy.intro}</p>
        </div>
        <TemplateBrowser items={listAutomationTemplates(locale)} locale={locale} gallery={localePath("/templates", locale)} />
      </section>
    </LandingPageShell>
  );
}
