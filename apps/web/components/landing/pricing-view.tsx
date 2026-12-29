import "./pricing.css";
import { Illustration } from "@/components/landing/illustration";
import { ArrowRight, ArrowUpRight, Check } from "lucide-react";
import { EntryLink } from "@/components/landing/entry-link";
import { keepWords } from "@/components/landing/keep-words";
import {
  LANDING_BODY,
  LANDING_FRAME,
  LANDING_H2,
  LANDING_SECTION,
  LandingClosingCta,
  LandingFaq,
  LandingPageShell,
} from "@/components/landing/landing-primitives";
import { getLandingMessages } from "@/components/landing/messages";
import { ACCENT, MUTED, PRIMARY_BUTTON } from "@/components/landing/palette";
import { TEAM_TIERS, TOP_UP_PACKS } from "@/components/landing/pricing-copy";
import { PricingTierPicker, type PricingTierOption } from "@/components/landing/pricing-tier-picker";
import { OPENWAKA_REPOSITORY_URL, PRICING_PATH } from "@/lib/landing-path";
import { localeTag, type Locale } from "@/lib/locale";
import { applicationRequired } from "@/lib/early-access-config";
import { EARLY_ACCESS_COPY } from "@/components/landing/early-access-copy";

const OUTLINE_BUTTON =
  "inline-flex h-11 items-center justify-center gap-2 rounded-md border border-[#D6D6D6] bg-white px-5 text-[15.5px] font-medium text-[#111111] transition-colors hover:border-[#111111] hover:bg-[#F7F7F7] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1029D6]";

function fillTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");
}

function formatPriceUsd(amount: number, locale: Locale): string {
  return locale === "pt-BR" ? `US$ ${amount}` : `$${amount}`;
}

export async function PlanGrid({ locale }: { locale: Locale }) {
  const { pricing } = await getLandingMessages();
  const access = applicationRequired() ? EARLY_ACCESS_COPY[locale] : null;
  const numberFormat = new Intl.NumberFormat(localeTag(locale));

  const tierOptions: PricingTierOption[] = TEAM_TIERS.map((tier) => {
    const price = formatPriceUsd(tier.priceUsd, locale);
    const credits = numberFormat.format(tier.credits);
    return {
      id: tier.id,
      price,
      perMonth: pricing.plans.team.perMonth,
      creditsPerMonth: fillTemplate(pricing.plans.team.creditsPerMonth, { credits }),
      creditsShort: fillTemplate(pricing.plans.team.creditsShort, { credits }),
      ctaStart: fillTemplate(pricing.plans.team.ctaStart, { price }),
      ctaSignedIn: fillTemplate(pricing.plans.team.ctaSignedIn, { price }),
    };
  });

  return (
    <>
      <h2 className="sr-only">{keepWords(pricing.plans.sectionLabel)}</h2>
      <div className={access ? "plan-grid access-plans" : "plan-grid"}>
        <article className={access ? "access-plan" : undefined}>
          <h3>{keepWords(pricing.plans.free.name)}</h3>
          <p>{pricing.plans.free.subtitle}</p>
          <div className="plan-actions">
            <p className="plan-price">{pricing.plans.free.price}{access ? <span> {access.credits}</span> : null}</p>
            <p className="plan-terms">{pricing.plans.free.cadence}</p>
            <EntryLink placement="pricing" className={access ? `${PRIMARY_BUTTON} px-5` : OUTLINE_BUTTON} start={pricing.plans.free.ctaStart}
              openConsole={pricing.plans.free.ctaSignedIn} arrow={false} />
          </div>
          <PlanFeatureList items={pricing.plans.free.features} />
        </article>
        <article className="team-plan">
          <h3>{keepWords(pricing.plans.team.name)}</h3>
          <p>{pricing.plans.team.subtitle}</p>
          <PricingTierPicker label={pricing.plans.team.tierLabel} options={tierOptions} accessNotice={access?.teamNotice} />
          <PlanFeatureList items={pricing.plans.team.features} accent />
        </article>
        <article>
          <h3>{keepWords(pricing.plans.selfHosted.name)}</h3>
          <p>{pricing.plans.selfHosted.subtitle}</p>
          <div className="plan-actions">
            <p className="plan-price">{pricing.plans.selfHosted.price}</p>
            <p className="plan-terms">{pricing.plans.selfHosted.cadence}</p>
            <a href={OPENWAKA_REPOSITORY_URL} target="_blank" rel="noopener noreferrer" className={OUTLINE_BUTTON}>
              {pricing.plans.selfHosted.cta}
              <ArrowUpRight aria-hidden size={16} />
            </a>
          </div>
          <PlanFeatureList items={pricing.plans.selfHosted.features} />
        </article>
      </div>
    </>
  );
}

export async function PricingView({ locale }: { locale: Locale }) {
  const { pricing, landing } = await getLandingMessages();
  const access = applicationRequired();
  const numberFormat = new Intl.NumberFormat(localeTag(locale));

  const topUpRows = TOP_UP_PACKS.map((pack) => ({
    id: pack.id,
    credits: fillTemplate(pricing.plans.team.creditsShort, { credits: numberFormat.format(pack.credits) }),
    price: formatPriceUsd(pack.priceUsd, locale),
  }));

  return (
    <LandingPageShell locale={locale} path={PRICING_PATH}>
      <section aria-labelledby="pricing-hero" className={access ? "pricing-stage access-pricing" : "pricing-stage"}>
        <div className={LANDING_FRAME}>
          <div className="pricing-intro">
            <Illustration scene="pricing" eager />
            <h1 id="pricing-hero">{keepWords(pricing.hero.title)}</h1>
            <p>{pricing.hero.body}</p>
            {!access && <><EntryLink placement="pricing" className={`${PRIMARY_BUTTON} h-12 px-7`}
              start={landing.start} openConsole={landing.openConsole} />
            <EntryLink placement="pricing" target="/checkout?tier=20k" className="mt-2 inline-flex min-h-10 items-center text-sm font-medium text-(--blue) underline underline-offset-4">
              {pricing.hero.enterPromotion}
            </EntryLink></>}
          </div>
          <PlanGrid locale={locale} />
        </div>
      </section>

      <section className={`${LANDING_FRAME} ${LANDING_SECTION}`} aria-labelledby="usage-title">
        <h2 className="text-center" id="usage-title">{keepWords(pricing.usage.title)}</h2>
        <p className="mx-auto mt-4 mb-10 max-w-[64ch] text-center text-lg text-balance">{pricing.usage.body}</p>
        <div className="grid gap-5 md:grid-cols-3">
          {pricing.usage.examples.map((example, index) => (
            <article key={example.title} className="usage-example">
              <Illustration scene={index === 0 ? "product" : index === 1 ? "seo" : "schedule"} />
              <h3>{keepWords(example.title)}</h3>
              <blockquote>“{example.prompt}”</blockquote>
              <p>{example.detail}</p>
            </article>
          ))}
        </div>
      </section>

      {/* Top-up packs & auto top-up */}
      <section id="top-ups" aria-labelledby="pricing-top-ups" className="scroll-mt-16 bg-[#F7F7F7]">
        <div className={`${LANDING_FRAME} flex flex-col gap-10 ${LANDING_SECTION}`}>
          <div className="flex flex-wrap items-end justify-between gap-6">
            <div className="flex max-w-[660px] flex-col gap-4">
              <h2 id="pricing-top-ups" className={LANDING_H2}>
                {keepWords(pricing.topUps.title)}
              </h2>
              <p className={`max-w-[62ch] ${LANDING_BODY}`}>{pricing.topUps.body}</p>
            </div>
            <EntryLink
              placement="pricing"
              target="/billing"
              className={`shrink-0 ${OUTLINE_BUTTON}`}
              start={pricing.topUps.ctaStart}
              openConsole={pricing.topUps.ctaSignedIn}
              arrow={false}
            />
          </div>

          <div className="grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:items-stretch">
            {/* One-time top-up packs table */}
            <div className="flex flex-col overflow-hidden rounded-xl border border-[#E5E5E5] bg-white">
              <div className="border-b border-[#E5E5E5] px-6 py-5 sm:px-8">
                <h3 className="text-[15.5px] font-bold tracking-[-0.01em] text-[#111111]">
                  {keepWords(pricing.topUps.packs.title)}
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-[15.5px] tabular-nums">
                  <caption className="sr-only">{pricing.topUps.packs.caption}</caption>
                  <thead>
                    <tr className="bg-[#FBFBFB] text-[13.5px] text-[#5E5E5E]">
                      <th scope="col" className="border-b border-[#E5E5E5] px-6 py-3 font-medium sm:px-8">
                        {pricing.topUps.packs.colPack}
                      </th>
                      <th scope="col" className="border-b border-[#E5E5E5] px-6 py-3 font-medium">
                        {pricing.topUps.packs.colCredits}
                      </th>
                      <th scope="col" className="border-b border-[#E5E5E5] px-6 py-3 text-right font-medium sm:px-8">
                        {pricing.topUps.packs.colPrice}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {topUpRows.map((row) => (
                      <tr key={row.id} className="border-b border-[#EDEDED] last:border-b-0">
                        <th scope="row" className="px-6 py-3.5 font-semibold text-[#111111] sm:px-8">
                          {row.id}
                        </th>
                        <td className={`px-6 py-3.5 ${MUTED}`}>{row.credits}</td>
                        <td className="px-6 py-3.5 text-right font-semibold text-[#111111] sm:px-8">{row.price}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className={`mt-auto border-t border-[#E5E5E5] bg-[#FBFBFB] px-6 py-4 text-[13.5px] leading-[1.6] sm:px-8 ${MUTED}`}>
                {pricing.topUps.packs.note}
              </p>
            </div>

            {/* Auto top-up */}
            <div className="flex flex-col gap-5 rounded-xl border border-[#E5E5E5] bg-white p-6 sm:p-8">
              <div className="flex flex-col gap-2">
                <h3 className="text-[15.5px] font-bold tracking-[-0.01em] text-[#111111]">{keepWords(pricing.topUps.auto.title)}</h3>
                <p className={`text-[15.5px] leading-[1.65] ${MUTED}`}>{pricing.topUps.auto.body}</p>
              </div>
              <dl className="m-0 flex flex-col border-t border-[#E5E5E5]">
                {pricing.topUps.auto.rows.map((row) => (
                  <div
                    key={row.k}
                    className="grid gap-1 border-b border-[#EDEDED] py-4 last:border-b-0 last:pb-0 sm:grid-cols-[minmax(0,148px)_minmax(0,1fr)] sm:gap-4"
                  >
                    <dt className={`text-[13.5px] font-medium ${MUTED}`}>{row.k}</dt>
                    <dd className="m-0 text-[15.5px] leading-[1.55] text-[#111111] tabular-nums">{row.v}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </div>
      </section>

      {/* How credits & billing work */}
      <section id="how-credits-work" aria-labelledby="pricing-how" className="scroll-mt-16 bg-white">
        <div className={`${LANDING_FRAME} flex flex-col gap-10 sm:gap-12 ${LANDING_SECTION}`}>
          <div className="flex flex-wrap items-end justify-between gap-6">
            <div className="flex max-w-[660px] flex-col gap-4">
              <h2 id="pricing-how" className={LANDING_H2}>
                {keepWords(pricing.howItWorks.title)}
              </h2>
              <p className={`max-w-[60ch] ${LANDING_BODY}`}>{pricing.howItWorks.body}</p>
            </div>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 border-y border-[#E5E5E5] py-2.5 text-[13.5px]">
              <span className={`font-medium ${MUTED}`}>{pricing.howItWorks.spendOrderLabel}:</span>
              <ol className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {pricing.howItWorks.spendOrder.map((step, index) => (
                  <li key={step} className="inline-flex items-center gap-2 font-semibold text-[#111111]">
                    {index > 0 ? <ArrowRight aria-hidden="true" className="size-3.5 text-[#8A8A8A]" strokeWidth={1.8} /> : null}
                    <span>{step}</span>
                  </li>
                ))}
              </ol>
            </div>
          </div>

          <div className="grid gap-10 md:grid-cols-3">
            {pricing.howItWorks.items.map((item, index) => (
              <div key={item.title} className="flex flex-col gap-3 border-t-2 border-[#111111] pt-5">
                <Illustration scene={index === 0 ? "pricing" : index === 1 ? "team" : "approval"} className="mx-auto max-w-52" />
                <h3 className="text-xl font-semibold">{keepWords(item.title)}</h3>
                <p className={LANDING_BODY}>{item.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* FAQ */}
      <LandingFaq title={pricing.faq.title} items={pricing.faq.items} surface="muted" />

      {/* Closing CTA targeting /billing */}
      <div className="pt-12">
        <LandingClosingCta
          title={pricing.cta.title}
          body={pricing.cta.body}
          start={pricing.cta.start}
          openConsole={pricing.cta.openConsole}
          target="/billing"
        />
      </div>
    </LandingPageShell>
  );
}

function PlanFeatureList({ items, accent = false }: { items: readonly string[]; accent?: boolean }) {
  return (
    <ul className="flex flex-col gap-3 border-t border-[#E5E5E5] pt-6">
      {items.map((item) => (
        <li key={item} className="flex items-start gap-3 text-[15.5px] leading-[1.6] text-[#111111]">
          <Check
            aria-hidden="true"
            className={`mt-[4px] size-4 shrink-0 ${accent ? ACCENT.text : "text-[#5E5E5E]"}`}
            strokeWidth={2.2}
          />
          <span className="text-pretty">{item}</span>
        </li>
      ))}
    </ul>
  );
}
