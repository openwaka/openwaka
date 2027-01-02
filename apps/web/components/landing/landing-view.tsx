import { ArrowUpRight, Check, Plus } from "lucide-react";
import { getTranslations } from "next-intl/server";
import Image from "next/image";
import { preload } from "react-dom";
import { ChannelLogo } from "@/components/brand-icons";
import { INTEGRATIONS, INTEGRATION_ROWS, LandingFooter } from "@/components/landing/channel-links";
import { CompareTabs } from "@/components/landing/compare-tabs";
import { SURFACES, type LandingCopy, type Surface } from "@/components/landing/copy";
import { DemoBookingLink, EntryLink } from "@/components/landing/entry-link";
import { HomeDemo } from "@/components/landing/home-demo";
import { Illustration } from "@/components/landing/illustration";
import { keepWords } from "@/components/landing/keep-words";
import { LandingNav } from "@/components/landing/landing-nav";
import { LandingClosingCta } from "@/components/landing/landing-primitives";
import { LaunchFilm } from "@/components/landing/launch-film";
import { AISA_CONTACT_URL } from "@/components/landing/legal-content";
import { getLandingMessages } from "@/components/landing/messages";
import { OpenSource } from "@/components/landing/open-source";
import { LANDING_FRAME as FRAME, MUTED, PRIMARY_BUTTON, SUBTLE } from "@/components/landing/palette";
import { PlanGrid } from "@/components/landing/pricing-view";
import { navMenus } from "@/components/landing/product-nav";
import { RotatingWords } from "@/components/landing/rotating-words";
import { SampleAvatar } from "@/components/landing/sample-avatar";
import { StillCard, TeamMemoryCard } from "@/components/landing/sample-cards";
import { TeamExamples } from "@/components/landing/team-examples";
import { SignatureLine } from "@/components/setall-logo";
import { WakaMark } from "@/components/waka-mark";
import { Link } from "@/i18n/navigation";
import { localePath } from "@/i18n/metadata";
import { demoBookingUrl, OPENWAKA_REPOSITORY_URL, PRICING_PATH, SLACK_PATH, TEAMS_PATH } from "@/lib/landing-path";
import type { Locale } from "@/lib/locale";
import "./landing-hero.css";
import { applicationRequired } from "@/lib/early-access-config";
import { EARLY_ACCESS_COPY } from "@/components/landing/early-access-copy";

/** Section heading. */
const H2 = "text-[30px] leading-[1.15] font-bold tracking-[-0.03em] sm:text-[44px]";
/** Large section heading. */
const H2_BIG = "text-[34px] leading-[1.1] font-bold tracking-[-0.035em] sm:text-[56px]";
const KICKER = "text-sm font-semibold text-[#1029D6]";
/** A rotating headline's ending that is only punctuation. */
const PUNCTUATION = /^\p{P}+$/u;
const BODY = `text-pretty text-[15px] leading-[1.75] ${MUTED}`;
const HERO_CHANNELS = ["slack", "teams", "whatsapp", "telegram"] as const;

export async function LandingView({ locale }: { locale: Locale }) {
  const [{ landing: copy, product, pricing }, hero, slack, teams] = await Promise.all([
    getLandingMessages(),
    getTranslations("Landing.hero"),
    getTranslations("Slack"),
    getTranslations("Teams"),
  ]);
  const primary = demoBookingUrl(process.env.WAKA_DEMO_BOOKING_URL);
  const booking = primary ? {
    primary,
    east: demoBookingUrl(process.env.WAKA_DEMO_BOOKING_EAST_URL),
    fallback: demoBookingUrl(process.env.WAKA_DEMO_BOOKING_FALLBACK_URL),
  } : undefined;
  // 2 KB, and the first thing read: without it the slogan shows in another face first.
  preload("/editorial/fonts/newsreader-slogan.woff2", { as: "font", type: "font/woff2", crossOrigin: "anonymous" });

  return (
    <div className="editorial home min-h-svh overflow-x-clip [color-scheme:light] selection:bg-[#1029D6]/15">
      <LandingNav copy={copy} locale={locale} menus={navMenus(product, locale, copy.nav)} />

      <main>
        <section aria-labelledby="landing-hero">
          <div className="panorama">
            <Image src="/editorial/meeting.webp" alt="" width={1536} height={1024} unoptimized preload />
          </div>
          <div className={`${FRAME} introduction`}>
            <div>
              <a href={OPENWAKA_REPOSITORY_URL} className="repo-link">
                <Image src="/brands/integrations/github.svg" alt="" width={17} height={17} />
                {copy.hero.repository}
                <span>GitHub <ArrowUpRight aria-hidden size={15} /></span>
              </a>
              {/* The brand's slogan, the same in every language. */}
              <h1 id="landing-hero" lang="en"><span>Just @Setall.</span> <span>All set.<SignatureLine /></span></h1>
            </div>
            <div className="hero-detail">
              <p className="hero-lead">{copy.hero.lead}</p>
              <p>
                {hero.rich("body", {
                  channels: (names) => (
                    <span>
                      <span className="sr-only">{names}</span>
                      <span aria-hidden="true">
                        {HERO_CHANNELS.map((id, i) => {
                          const last = HERO_CHANNELS.length - 1;
                          return (
                            <span key={id}>
                              {i === last && locale !== "zh" ? (locale === "pt-BR" ? " ou " : locale === "de" ? " oder " : " or ") : null}
                              <span className="whitespace-nowrap">
                                <span data-hero-channel={id}>
                                  <ChannelLogo id={id} className="size-[1.1em]" />
                                  {copy.channels.cards[id].name}
                                </span>
                                {locale === "zh" && i < last ? "、" : locale !== "zh" && i < last - 1 ? "," : null}
                              </span>
                              {locale !== "zh" && i < last - 1 ? " " : null}
                            </span>
                          );
                        })}
                      </span>
                    </span>
                  ),
                })}
              </p>
              <div className={booking ? "hero-actions with-booking" : "hero-actions"}>
                <EntryLink ticket placement="hero" className={`h-[52px] px-7 text-base ${PRIMARY_BUTTON}`} start={copy.start} openConsole={copy.openConsole} />
                {booking && <DemoBookingLink urls={booking} label={copy.liveDemo.book} placement="hero" />}
                <div className={booking ? "basis-full" : "contents"}>
                  <LaunchFilm label={booking ? copy.liveDemo.video : copy.seeMore} close={locale === "zh" ? "关闭" : locale === "pt-BR" ? "Fechar" : locale === "de" ? "Schließen" : "Close"} />
                </div>
              </div>
            </div>
          </div>
        </section>

        <section id="what" aria-label={copy.nav.what} className={`${FRAME} scroll-mt-20 pb-16 sm:pb-24`}>
          <HomeDemo locale={locale} copy={copy.demo} names={Object.fromEntries(SURFACES.map((id) => [id, copy.channels.cards[id].name])) as Record<Surface, string>} />
          <p className="mt-6 text-center text-sm text-[#655f56]">{copy.hero.note}</p>
        </section>

        <section id="integrations" aria-labelledby="landing-integrations" className="scroll-mt-16 border-y border-[#EFEFEF] bg-[#FBFBFB] py-14 sm:py-20">
          <div className={`${FRAME} flex flex-wrap items-end justify-between gap-x-10 gap-y-5`}>
            <div className="flex max-w-[640px] flex-col gap-2.5">
              <h2 id="landing-integrations" className="text-[26px] leading-[1.18] font-bold tracking-[-0.03em] sm:text-[34px]">
                {keepWords(copy.integrations.title)}
              </h2>
              <p className={`text-pretty text-[15px] leading-[1.7] sm:text-base ${MUTED}`}>{copy.integrations.body}</p>
            </div>
            <Link
              href="/integrations"
              className="inline-flex h-11 shrink-0 items-center rounded-md border border-[#111111] bg-white px-5 text-[15px] font-medium transition-colors hover:bg-[#111111] hover:text-white"
            >
              {copy.integrations.all} →
            </Link>
          </div>

          <div className="landing-marquee-fade mx-auto mt-9 flex max-w-[1440px] flex-col gap-3 overflow-hidden sm:mt-11">
            {INTEGRATION_ROWS.map((row, rowIndex) => (
              <div key={rowIndex} className="landing-marquee-row overflow-hidden">
                <div className={`flex w-max motion-reduce:w-auto ${rowIndex % 2 === 1 ? "landing-marquee-track-reverse" : "landing-marquee-track"}`}>
                  {[false, true].map((duplicate) => (
                    <ul
                      key={duplicate ? "dup" : "main"}
                      aria-hidden={duplicate ? true : undefined}
                      className={`flex shrink-0 gap-3 pr-3 ${duplicate ? "motion-reduce:hidden" : "motion-reduce:flex-wrap motion-reduce:px-5 motion-reduce:pr-5 sm:motion-reduce:px-12"}`}
                    >
                      {row.map(([name, file]) => (
                        <li
                          key={name}
                          className="flex shrink-0 items-center gap-2.5 rounded-xl border border-[#E5E5E5] bg-white px-4 py-3 text-[14px] font-medium whitespace-nowrap text-[#111111] transition-colors hover:border-[#111111]"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element -- tiny static icons from the OOMOL catalog */}
                          <img src={`/brands/integrations/${file}`} alt="" width={24} height={24} className="size-6 shrink-0 object-contain" />
                          <span>{name}</span>
                        </li>
                      ))}
                    </ul>
                  ))}
                </div>
              </div>
            ))}
          </div>

          <div className={`${FRAME} mt-8 flex flex-wrap items-center gap-2 text-[13px]`}>
            {copy.integrations.categories.map((category) => (
              <span key={category} className="rounded-full border border-[#E5E5E5] bg-white px-3 py-1 text-[#5E5E5E]">
                {category}
              </span>
            ))}
            <span className="rounded-full border border-[#1029D6]/25 bg-[#EEF1FD] px-3 py-1 font-medium text-[#1029D6]">
              {copy.integrations.mcp}
            </span>
            <span className="rounded-full border border-[#1029D6]/25 bg-[#EEF1FD] px-3 py-1 font-medium text-[#1029D6]">
              {copy.integrations.builtin}
            </span>
          </div>
        </section>

        <section aria-labelledby="landing-rotate" className={`${FRAME} flex flex-col items-center gap-9 py-20 text-center sm:py-32`}>
          <h2 id="landing-rotate" className="text-[32px] leading-[1.2] font-bold tracking-[-0.035em] sm:text-[56px]">
            <span className="sr-only">{copy.rotate.sentence}</span>
            <span aria-hidden>
              {copy.rotate.before}
              <br />
            </span>
            {/* A closing mark (English, Portuguese) stays on the word's line; Chinese closes with words on a line of its own. */}
            {PUNCTUATION.test(copy.rotate.after) ? (
              <RotatingWords words={copy.rotate.words} suffix={copy.rotate.after} className="text-[#1029D6]" />
            ) : (
              <>
                <RotatingWords words={copy.rotate.words} className="text-[#1029D6]" />
                <span aria-hidden>
                  <br />
                  {copy.rotate.after}
                </span>
              </>
            )}
          </h2>
          <EntryLink
            placement="use_cases"
            className="inline-flex h-[52px] items-center justify-center rounded-md bg-[#111111] px-7 text-base font-medium text-white transition-colors hover:bg-[#333333] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111111]"
            start={copy.start}
            openConsole={copy.openConsole}
            arrow={false}
          />
        </section>

        <Collab copy={copy} />
        <Why copy={copy} />

        <section id="channels" aria-labelledby="landing-channels" className="scroll-mt-16 border-t border-[#EFEFEF]">
          <div className={`${FRAME} flex flex-col gap-10 py-16 sm:py-28`}>
            <h2 id="landing-channels" className={H2}>{keepWords(copy.channels.title)}</h2>
            <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {SURFACES.map((id) => {
                const card = copy.channels.cards[id];
                const link = "flex-none text-[15px] underline underline-offset-4 transition-colors hover:text-[#1029D6]";
                return (
                  <li key={id} className="flex flex-col gap-3.5 rounded-xl border border-[#E5E5E5] bg-white p-6">
                    <ChannelLogo id={id} className="size-10" />
                    <h3 className="text-[22px] font-bold">{keepWords(card.name)}</h3>
                    <p className={`text-pretty text-[15.5px] leading-[1.75] ${MUTED}`}>{card.body}</p>
                    {/* Each card opens the demo above on its app's tab (home-demo.tsx reads the hash). Slack and Teams also have dedicated pages. */}
                    <div className="mt-auto flex flex-wrap gap-x-5 gap-y-2">
                      <a href={`#demo-${id}`} className={link}>{card.demo} →</a>
                      {id === "slack" && (applicationRequired()
                        ? <EntryLink placement="getting_started" target={localePath(SLACK_PATH, locale)} className={link}>{slack("add")} →</EntryLink>
                        : <Link href={SLACK_PATH} className={link}>{slack("add")} →</Link>)}
                      {id === "teams" && <Link href={TEAMS_PATH} className={link}>{teams("add")} →</Link>}
                    </div>
                  </li>
                );
              })}
            </ul>
            <p className={`-mt-4 text-sm ${SUBTLE}`}>{copy.channels.note}</p>
          </div>
        </section>

        <Steps copy={copy} locale={locale} />
        <TeamExamples product={product} action={copy.start} />

        <section id="compare" aria-labelledby="landing-compare" className="border-t border-[#EFEFEF]">
          <div className={`${FRAME} flex flex-col gap-9 py-16 sm:py-28`}>
            <div className="flex flex-col gap-3.5">
              <p className={KICKER}>{copy.compare.kicker}</p>
              <h2 id="landing-compare" className={H2}>{keepWords(copy.compare.title)}</h2>
              <p className={`max-w-[640px] text-pretty text-[17px] leading-[1.65] sm:text-[18px] ${MUTED}`}>{copy.compare.body}</p>
            </div>
            <CompareTabs copy={copy.compare} />
            <p className={`text-[13px] ${SUBTLE}`}>{copy.compare.note}</p>
          </div>
        </section>

        <OpenSource copy={copy.source} />
        <Trust copy={copy} />
        <section aria-labelledby="home-pricing" className="pricing-stage">
          <div className={FRAME}>
            <div className="pricing-intro">
              <Illustration scene="pricing" />
              <h2 id="home-pricing">{keepWords(pricing.hero.title)}</h2>
              <p>{pricing.hero.body}</p>
              <Link href={PRICING_PATH} className="font-semibold text-[#142cc6] hover:underline">{copy.nav.pricing} →</Link>
            </div>
            <PlanGrid locale={locale} />
          </div>
        </section>
        {booking && (
          <section id="live-demo" aria-labelledby="live-demo-title" className={FRAME}>
            <Illustration scene="schedule" />
            <div>
              <h2 id="live-demo-title">{copy.liveDemo.title[0]} <em>{copy.liveDemo.title[1]}</em></h2>
              <p>{copy.liveDemo.body}</p>
            </div>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 lg:flex-col">
              <DemoBookingLink urls={booking} label={copy.liveDemo.book} placement="after_plans" />
              <DemoBookingLink urls={booking} label={copy.liveDemo.otherTimes} placement="other_times" />
              <a href={AISA_CONTACT_URL} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-1 text-sm font-medium underline-offset-4 hover:underline">
                {copy.liveDemo.contact} <ArrowUpRight aria-hidden size={15} />
              </a>
            </div>
          </section>
        )}
        <FaqSection faq={copy.faq} />
        <div id="start">
          <LandingClosingCta title={copy.cta.title} body={copy.cta.body} start={copy.start}
            openConsole={copy.openConsole} secondary={{ href: "#channels", label: copy.cta.other }} />
        </div>
      </main>

      <LandingFooter locale={locale} path="/" />
    </div>
  );
}


const BUBBLE = "rounded-[16px] rounded-tl-[6px] px-[13px] py-[9px]";

/** A message with "@Waka" in it, the mention in the brand blue as chat apps show it. */
function WithMention({ text }: { text: string }) {
  return text.split(/(@Setall)/).map((part, index) => (part === "@Setall" ? <span key={index} className="text-[#1029D6]">@Setall</span> : part));
}

/** People and Waka in one group chat: a still sample where Waka finds the cause and asks the right person on a card. */
function Collab({ copy }: { copy: LandingCopy }) {
  const c = copy.collab;
  return (
    <section aria-labelledby="landing-collab" className="bg-[#F7F7F7]">
      <div className={`${FRAME} flex flex-wrap items-center gap-x-[72px] gap-y-12 py-16 sm:py-28`}>
        <div className="flex min-w-0 flex-[1_1_340px] flex-col gap-5">
          <Illustration scene="team" className="max-w-72" />
          <h2 id="landing-collab" className={H2}>{keepWords(c.title)}</h2>
          <p className={`text-pretty text-[17px] leading-[1.75] ${MUTED}`}>{c.body}</p>
        </div>
        <figure aria-label={c.label} className="m-0 flex min-w-0 flex-[1.3_1_480px] flex-col gap-[18px] overflow-hidden rounded-[16px] border border-[#E5E5E5] bg-white p-5 text-sm sm:p-6">
          <span className={`self-end rounded-full border border-[#E5E5E5] px-2 py-0.5 text-xs ${SUBTLE}`}>{copy.demo.sample}</span>
          <div className="flex items-start gap-3">
            <SampleAvatar name={c.who} className="size-[34px] text-xs" />
            <span className="flex min-w-0 flex-col gap-[5px]">
              <span className={`text-xs ${SUBTLE}`}>{c.who} · {c.where}</span>
              <span className={`${BUBBLE} bg-[#F2F2F2] leading-[1.55]`}><WithMention text={c.ask} /></span>
            </span>
          </div>
          <div className="flex items-start gap-3">
            <WakaMark aria-hidden className="size-[34px] shrink-0" />
            <span className="flex min-w-0 flex-col gap-1.5">
              <span className={`text-xs ${SUBTLE}`}>Setall</span>
              <span className={`${BUBBLE} bg-[#EEF1FD] leading-[1.6]`}>{c.answer}</span>
              <StillCard card={c.card} ask={copy.demo.ask} />
            </span>
          </div>
        </figure>
      </div>
    </section>
  );
}

/** Why Waka is a coworker: three cards, each over a small picture of the point. */
function Why({ copy }: { copy: LandingCopy }) {
  const w = copy.why;
  const tile = "flex h-[52px] items-center justify-center rounded-md border border-[#E5E5E5] bg-white";
  const pictures = [
    <div key="report" className="flex flex-col justify-center gap-2.5 text-[13px]">
      <span className="flex items-start gap-2.5">
        <WakaMark aria-hidden className="size-7 shrink-0" />
        <span className="rounded-xl border border-[#E5E5E5] bg-white px-[11px] py-2 leading-[1.5]">{w.report.line}</span>
      </span>
      <span className="ml-[38px] flex flex-col gap-[3px] rounded-xl border border-[#E5E5E5] bg-white px-3 py-2.5">
        <span className="font-semibold">{w.report.title}</span>
        <span className={`text-xs ${SUBTLE}`}>{w.report.meta}</span>
      </span>
    </div>,
    <div key="tools" className="grid grid-cols-3 content-center gap-2.5">
      {INTEGRATIONS.filter(([name]) => ["Gmail", "BigCommerce", "AfterShip", "Attio", "Google Search Console"].includes(name)).map(([name, file]) => (
        <span key={name} className={tile}>
          {/* eslint-disable-next-line @next/next/no-img-element -- a small static SVG */}
          <img src={`/brands/integrations/${file}`} alt={name} width={26} height={26} className="size-[26px]" />
        </span>
      ))}
      <span className="flex h-[52px] items-center justify-center rounded-md bg-[#111111] text-[13px] font-semibold text-white">+ {w.more}</span>
    </div>,
    <div key="memory" className="flex items-center">
      <TeamMemoryCard memory={w.memory} />
    </div>,
  ];
  return (
    <section aria-labelledby="landing-why">
      <div className={`${FRAME} flex flex-col gap-12 py-20 sm:py-32`}>
        <div className="flex max-w-[760px] flex-col gap-3.5">
          <p className={KICKER}>{w.kicker}</p>
          <h2 id="landing-why" className={H2_BIG}>{keepWords(w.title)}</h2>
        </div>
        <div className="grid gap-6 md:grid-cols-3">
          {w.items.map((item, index) => (
            <div key={item.title} className="flex flex-col overflow-hidden rounded-xl border border-[#E5E5E5]">
              <div aria-hidden className="flex h-[220px] flex-col justify-center border-b border-[#E5E5E5] bg-[#F7F7F7] p-6">{pictures[index]}</div>
              <div className="flex flex-col gap-2.5 p-6">
                <h3 className="text-[21px] font-bold">{keepWords(item.title)}</h3>
                <p className={BODY}>{item.body}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/** Getting started: three steps, each over a small picture. */
function Steps({ copy, locale }: { copy: LandingCopy; locale: Locale }) {
  const s = copy.steps;
  const access = applicationRequired() ? EARLY_ACCESS_COPY[locale] : null;
  const pictures = [
    <span key="apps" className="flex items-center justify-center gap-[18px]">
      {SURFACES.map((id) => (
        <ChannelLogo key={id} id={id} className="size-11" />
      ))}
    </span>,
    <span key="tools" className="flex items-center justify-center gap-3">
      {INTEGRATIONS.filter(([name]) => ["Gmail", "BaseLinker", "PostHog"].includes(name)).map(([name, file]) => (
        // eslint-disable-next-line @next/next/no-img-element -- a small static SVG
        <img key={name} src={`/brands/integrations/${file}`} alt="" width={34} height={34} className="size-[34px]" />
      ))}
      <span className="inline-flex h-10 items-center rounded-md border border-[#D6D6D6] bg-white px-3.5 text-[13px]">{s.connect}</span>
    </span>,
    <span key="ask" className="flex items-center justify-center px-6">
      <span className="rounded-[16px] rounded-tl-[6px] bg-[#F2F2F2] px-3.5 py-2.5 text-sm">
        <span className="text-[#1029D6]">@Setall</span> {s.ask}
      </span>
    </span>,
  ];
  if (access) {
    pictures[0] = <span key="apply" className="access-step-form"><span>you@company.com</span><b>{access.short}</b></span>;
    pictures[1] = <span key="approved" className="access-stamp-ticket"><span><strong>{access.amount}</strong>{access.credits}</span><b>{access.approved}</b></span>;
  }
  return (
    <section aria-labelledby="landing-steps" className={access ? "access-steps bg-[#F7F7F7]" : "bg-[#F7F7F7]"}>
      <div className={`${FRAME} flex flex-col gap-12 py-16 sm:py-28`}>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <h2 id="landing-steps" className={H2}>{keepWords(s.title)}</h2>
          <EntryLink placement="getting_started" className={`h-12 px-6 text-base ${PRIMARY_BUTTON}`} start={copy.start} openConsole={copy.openConsole} arrow={false} />
        </div>
        <ol className="grid gap-6 md:grid-cols-3">
          {s.items.map((item, index) => (
            <li key={item.title} className="flex flex-col overflow-hidden rounded-xl border border-[#E5E5E5] bg-white">
              <span aria-hidden className="flex h-[150px] items-center justify-center border-b border-[#E5E5E5]">{pictures[index]}</span>
              <span className="flex flex-col gap-2 p-6">
                <span className="text-[13px] font-semibold tabular-nums text-[#1029D6]">{String(index + 1).padStart(2, "0")}</span>
                <h3 className="text-[20px] font-bold">{keepWords(item.title)}</h3>
                <p className={BODY}>{item.body}</p>
              </span>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

/** Works on its own but asks first: what it does alone and what waits for a person, beside a deletion that asks on a card. */
function Trust({ copy }: { copy: LandingCopy }) {
  const t = copy.trust;
  return (
    <section id="trust" aria-labelledby="landing-trust" className="scroll-mt-16">
      <div className={`${FRAME} flex flex-wrap items-center gap-x-[72px] gap-y-12 py-16 sm:py-28`}>
        <div className="flex min-w-0 flex-[1_1_380px] flex-col gap-6">
          <Illustration scene="approval" className="max-w-64" />
          <h2 id="landing-trust" className={H2}>{keepWords(t.title)}</h2>
          <ul className="flex flex-col gap-4">
            {t.points.map((point) => (
              <li key={point} className="flex gap-3 text-base leading-[1.65]">
                <Check aria-hidden className="mt-[3px] size-5 shrink-0 text-[#1029D6]" strokeWidth={2.2} />
                {point}
              </li>
            ))}
          </ul>
        </div>
        <figure aria-label={t.label} className="m-0 flex min-w-0 flex-[1.2_1_460px] flex-col gap-[18px] overflow-hidden rounded-[16px] border border-[#E5E5E5] bg-[#FBFBFB] p-5 text-sm sm:p-6">
          <span className={`self-end rounded-full border border-[#E5E5E5] bg-white px-2 py-0.5 text-xs ${SUBTLE}`}>{copy.demo.sample}</span>
          <div className="flex items-start gap-3">
            <SampleAvatar name={t.card.approver} className="size-[34px] text-xs" />
            <span className={`${BUBBLE} bg-[#F2F2F2] leading-[1.55]`}>
              <span className="text-[#1029D6]">@Setall</span> {t.ask}
            </span>
          </div>
          <div className="flex items-start gap-3">
            <WakaMark aria-hidden className="size-[34px] shrink-0" />
            <span className="flex min-w-0 flex-col gap-1.5">
              <span className={`${BUBBLE} bg-[#EEF1FD] leading-[1.6]`}>{t.answer}</span>
              <StillCard card={t.card} ask={copy.demo.ask} />
            </span>
          </div>
        </figure>
      </div>
    </section>
  );
}

/**
 * FAQ: native <details>, so collapsed answers are still in the HTML for search engines and AI. The first four show;
 * the rest sit behind a native "show all" toggle. The same Q&A is also written as FAQPage data (page.tsx).
 */
function FaqSection({ faq }: { faq: LandingCopy["faq"] }) {
  const item = (entry: { q: string; a: string }) => (
    <details key={entry.q} className="group border-b border-[#E5E5E5]">
      <summary className="flex cursor-pointer list-none items-start justify-between gap-6 py-5 text-[16px] font-semibold [&::-webkit-details-marker]:hidden">
        {entry.q}
        <Plus aria-hidden className="mt-0.5 size-5 shrink-0 text-[#5E5E5E] transition-transform group-open:rotate-45" strokeWidth={1.6} />
      </summary>
      <p className={`-mt-1 max-w-[680px] pb-6 text-pretty text-[15px] leading-[1.75] ${MUTED}`}>{entry.a}</p>
    </details>
  );
  return (
    <section id="faq" aria-labelledby="landing-faq" className="scroll-mt-16 border-t border-[#EFEFEF]">
      <div className={`${FRAME} grid gap-x-16 gap-y-8 py-16 sm:py-28 lg:grid-cols-[minmax(0,260px)_minmax(0,1fr)]`}>
        <div>
          <h2 id="landing-faq" className={H2}>{keepWords(faq.title)}</h2>
          <Illustration scene="support" className="hidden max-w-56 lg:block" />
        </div>
        <div className="flex flex-col">
          <div className="border-t-2 border-[#111111]">{faq.items.slice(0, 4).map(item)}</div>
          <details className="group/more">
            {/* The summary stays in place when open (so keyboard focus is not lost) and reads "show fewer". */}
            <summary className="my-5 inline-flex h-11 cursor-pointer list-none items-center rounded-md border border-[#111111] bg-white px-[18px] text-[15px] transition-colors hover:bg-[#F4F4F4] [&::-webkit-details-marker]:hidden">
              <span className="group-open/more:hidden">{faq.more}</span>
              <span className="hidden group-open/more:inline">{faq.less}</span>
            </summary>
            {faq.items.slice(4).map(item)}
          </details>
        </div>
      </div>
    </section>
  );
}
