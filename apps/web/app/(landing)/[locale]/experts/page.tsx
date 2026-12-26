import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getMessages, getTranslations } from "next-intl/server";
import { ArrowDown, ArrowRight, ArrowUpRight, ChevronDown, Download, Mail } from "lucide-react";
import { partnerExample } from "@/components/landing/commission";
import { CommissionCalculator } from "@/components/landing/experts-controls";
import { Illustration } from "@/components/landing/illustration";
import { keepWords } from "@/components/landing/keep-words";
import { LANDING_FRAME, LandingFaq, LandingPageShell } from "@/components/landing/landing-primitives";
import { PRIMARY_BUTTON } from "@/components/landing/palette";
import { localePath, publicPageMetadata } from "@/i18n/metadata";
import { EXPERTS_PATH, PRICING_PATH } from "@/lib/landing-path";
import { htmlLanguage, type Locale } from "@/lib/locale";
import { applicationUrl } from "@/lib/partner-program";
import { SITE_ORIGIN } from "@/lib/site";

type Props = { params: Promise<{ locale: string }> };

const BODY = "text-[#524f49]";
const NOTE = "text-sm leading-[1.6] text-[#605e57]";
const LINK = "inline-flex items-center gap-1.5 text-[15px] font-[650] text-[var(--blue)] hover:underline";
const SECTION = "py-[clamp(56px,6vw,100px)]";
const HEADING_3 = "text-xl font-[650] tracking-[-.02em]";
/** Text in the referral steps. */
const STEP_TEXT = "mt-3 max-w-[60ch] leading-[1.65] " + BODY;
const TEMPLATE_LINK = "inline-flex min-h-11 cursor-pointer items-center gap-2 text-[15px] font-[650] text-[var(--blue)] hover:underline";

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  if (!applicationUrl) notFound();
  const locale = (await params).locale as Locale;
  const { Meta } = await getMessages();
  return publicPageMetadata({ path: EXPERTS_PATH, locale, ...Meta.experts });
}

export default async function ExpertsPage({ params }: Props) {
  if (!applicationUrl) notFound();
  const locale = (await params).locale as Locale;
  const { Experts: copy, Product } = await getMessages();
  const t = await getTranslations("Experts");
  const money = new Intl.NumberFormat(locale, { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  const { template } = copy;
  const demos = [
    { ...copy.agency, href: localePath("/", locale) + "#demo-slack" },
    { ...copy.creator, href: localePath("/solutions/b2b-lead-finder", locale) },
  ];
  const email = [template.subject, template.body].join("\n\n");
  const faq = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    url: SITE_ORIGIN + localePath(EXPERTS_PATH, locale),
    inLanguage: htmlLanguage(locale),
    mainEntity: copy.faq.items.map(({ q, a }) => ({
      "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a },
    })),
  };
  return (
    <LandingPageShell path={EXPERTS_PATH} locale={locale}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faq).replace(/</g, "\\u003c") }} />
      <section aria-labelledby="partner-title" className={LANDING_FRAME + " grid grid-cols-[1.14fr_1fr] items-center gap-[5%] py-[clamp(36px,3.6vw,68px)] max-[760px]:grid-cols-1 max-[760px]:gap-7 max-[760px]:pt-8 max-[760px]:pb-10"}>
        <div>
          <div className="mb-6 flex flex-wrap items-baseline gap-x-[18px] gap-y-1 max-[760px]:mb-[18px]">
            <p className="text-[15px] font-[650] text-[var(--blue)]">{Product.shared.menu.resources.partners.menu}</p>
            <p className={NOTE}>{copy.pilot}</p>
          </div>
          {/* Editorial CSS sizes every h1; this headline is longer, so it starts smaller. */}
          <h1 id="partner-title" className="text-[length:clamp(44px,5.45vw,88px)]! [&:lang(zh)]:text-[length:clamp(36px,4.6vw,76px)]!">
            {copy.headline} <em className="block text-[var(--blue)] [&:lang(zh)]:not-italic">{copy.accent}</em>
          </h1>
          <p className="mt-6 mb-7 max-w-[52ch] text-[length:clamp(17px,1.3vw,20px)] leading-[1.65] text-pretty max-[760px]:mt-[18px] max-[760px]:mb-5">{copy.intro}</p>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3 max-[1000px]:gap-x-3.5 max-[1000px]:text-sm">
            <a href={applicationUrl} className={PRIMARY_BUTTON + " min-h-13 px-7 max-[1000px]:px-4"}>
              {copy.apply}<ArrowRight aria-hidden size={18} />
            </a>
            <a href="#commission" className="inline-flex min-h-11 items-center gap-2 font-semibold hover:underline">
              {copy.estimate}<ArrowDown aria-hidden size={17} />
            </a>
          </div>
          <p id="partner-example" className={"mt-5 text-[15px] leading-normal " + BODY}>
            {t.rich("example", {
              spend: money.format(partnerExample.eligible), total: money.format(partnerExample.total),
              amount: (text) => <strong className="text-[var(--blue)]">{text}</strong>,
            })}
          </p>
        </div>
        <Illustration scene="experts" eager className="aspect-square! h-auto max-[760px]:mx-auto max-[760px]:max-w-80" />
      </section>
      <section className={LANDING_FRAME + " grid grid-cols-[.95fr_1fr_1fr] gap-x-[5%] gap-y-[30px] border-t border-[var(--rule)] py-[clamp(40px,5vw,80px)] max-[1000px]:grid-cols-2 max-[760px]:grid-cols-1"} aria-labelledby="demos-title">
        <h2 id="demos-title" className="max-[1000px]:col-span-full">{keepWords(copy.show)}</h2>
        {demos.map(({ title, body, link, href }) => (
          <div key={href} className="flex flex-col items-start">
            <h3 className={HEADING_3}>{keepWords(title)}</h3>
            <p className={"my-3 leading-[1.65] text-pretty max-[760px]:mb-1 " + BODY}>{body}</p>
            <a href={href} className={LINK + " mt-auto min-h-11"}>{link}<ArrowUpRight aria-hidden size={16} className="shrink-0" /></a>
          </div>
        ))}
      </section>
      <section id="commission" className="paper-tint" aria-labelledby="commission-title">
        <div className={LANDING_FRAME + " " + SECTION}>
          <div className="mb-8 flex flex-wrap items-end justify-between gap-5 max-[760px]:mb-6">
            <div>
              <h2 id="commission-title">{keepWords(copy.calc.title)}</h2>
              <p className={STEP_TEXT}>{copy.calc.intro}</p>
            </div>
            <a href={localePath(PRICING_PATH, locale)} className={LINK}>{copy.calc.pricing}<ArrowUpRight aria-hidden size={16} /></a>
          </div>
          <CommissionCalculator copy={copy.calc} locale={locale} />
          <p className={"mt-[18px] " + NOTE}>{copy.calc.note}</p>
        </div>
      </section>
      <section aria-labelledby="referrals-title" className={LANDING_FRAME + " " + SECTION + " grid grid-cols-[1.14fr_1fr] items-center gap-[10%] max-[760px]:grid-cols-1 max-[760px]:gap-7"}>
        <div className="min-w-0">
          <h2 id="referrals-title">{keepWords(copy.steps)}</h2>
          <ol className="mt-9">
            {copy.flow.map((step, index) => (
              <li key={step.title} className="flex gap-6 border-t border-[var(--rule)] py-6 max-[760px]:gap-3">
                <span aria-hidden className="min-w-[1em] text-[32px] leading-none font-normal text-[var(--blue)] [font-family:var(--display)]">0{index + 1}</span>
                <div className="min-w-0">
                  <h3 className={HEADING_3}>
                    {index === 0 ? (
                      <a href={applicationUrl} className="inline-flex items-center gap-2 text-[var(--blue)] hover:underline">
                        {step.title}<ArrowUpRight aria-hidden size={18} />
                      </a>
                    ) : step.title}
                  </h3>
                  <p className={STEP_TEXT}>{step.body}</p>
                  {index === 1 && (
                    <details id="referral-template" className="group mt-2">
                      <summary className={TEMPLATE_LINK + " [&::-webkit-details-marker]:hidden"}>
                        <Mail size={17} aria-hidden />{template.label}<ChevronDown size={16} aria-hidden className="group-open:rotate-180" />
                      </summary>
                      <div className="rounded-2xl border border-[var(--rule)] bg-[#fffefa] p-5 max-[760px]:p-4">
                        <strong>{template.subject}</strong>
                        <p className={STEP_TEXT + " text-[15px] whitespace-pre-line"}>{template.body}</p>
                        <a href={"data:text/plain;charset=utf-8," + encodeURIComponent(email)} download="waka-referral.txt" className={TEMPLATE_LINK + " mt-2"}>
                          <Download size={16} aria-hidden />{template.download}
                        </a>
                        <p className="max-w-[60ch] text-sm leading-[1.65] whitespace-pre-line text-[#605e57]">{template.note}</p>
                      </div>
                    </details>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </div>
        <div className="min-w-0 text-center text-balance">
          <Illustration scene="partner-kit" className="mx-auto mt-auto mb-5 max-w-[360px] max-[760px]:max-w-60" />
          <h3 className={HEADING_3}>{keepWords(copy.support)}</h3>
          <p className={STEP_TEXT}>{copy.benefits}</p>
        </div>
      </section>
      <LandingFaq {...copy.faq} surface="muted" />
      <section className="night-sky" aria-labelledby="partner-close">
        <div>
          <h2 id="partner-close">{keepWords(copy.closing)}</h2>
          <p>{copy.closingBody}</p>
          {/* A filled button instead of the outlined night-sky link. */}
          <a href={applicationUrl} className="gap-2.5! bg-[var(--paper)]! px-6! text-[var(--ink)]! hover:bg-[#fff0ce]! hover:text-[var(--blue)]!">
            {copy.apply}<ArrowRight aria-hidden size={18} />
          </a>
        </div>
      </section>
    </LandingPageShell>
  );
}
