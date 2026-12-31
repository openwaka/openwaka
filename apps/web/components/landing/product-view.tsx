import { OpenSource } from "@/components/landing/open-source";
import { Illustration } from "@/components/landing/illustration";
import { Link } from "@/i18n/navigation";
import { Check } from "lucide-react";
import { ChannelLogo } from "@/components/brand-icons";
import { INTEGRATIONS } from "@/components/landing/channel-links";
import { SlackSheetSample, SlackThreadStill } from "@/components/landing/demo-slack";
import { EntryLink } from "@/components/landing/entry-link";
import {
  LANDING_BODY,
  LANDING_FRAME,
  LANDING_H1,
  LANDING_H2,
  LANDING_SECTION,
  LandingClosingCta,
  LandingFaq,
  LandingPageShell,
  PlaybookCardList,
} from "@/components/landing/landing-primitives";
import { getLandingMessages } from "@/components/landing/messages";
import { ACCENT, MUTED, PRIMARY_BUTTON, SUBTLE } from "@/components/landing/palette";
import { SURFACES } from "@/components/landing/copy";
import { keepWords } from "@/components/landing/keep-words";
import type { ProductMessages, ProductSharedCopy } from "@/components/landing/product-copy";
import { StillCard, TeamMemoryCard } from "@/components/landing/sample-cards";
import { SampleAvatar } from "@/components/landing/sample-avatar";
import { WakaMark } from "@/components/waka-mark";
import { CONNECTOR_CATALOG_URL, PLAYBOOKS_PATH, PRODUCT_OVERVIEW, SECURITY_PATH, SOLUTION_PAGES, solutionHref, type SolutionPageId } from "@/lib/landing-path";
import type { Locale } from "@/lib/locale";
import { SKILL_SOLUTIONS, skillSolutionOf, skillSolutionsForAudience } from "@/lib/skill-solutions";

/** The playbooks `/product` shows under memory and skills: the first three in playbook order. */
const PRODUCT_PLAYBOOKS = SKILL_SOLUTIONS.slice(0, 3);

const BUBBLE = "rounded-[16px] rounded-tl-[6px] px-[13px] py-[9px]";
const TEXT_LINK = "text-base underline underline-offset-4 transition-colors hover:text-[#1029D6]";

/**
 * `/product`: Waka as a new coworker on the team. Each section answers one question a team asks about a new colleague,
 * over a still sample from the homepage: how you give it work, what it can touch, how it learns, how it hands work in,
 * what it asks first, and what is shared or private. Then Solutions for the work itself, the FAQ and the call to action.
 * No task or industry pages here: those are in Solutions.
 */
export async function ProductOverviewView({ locale }: { locale: Locale }) {
  const { landing: home, product } = await getLandingMessages();
  const { shared, overview, solutions } = product;
  const slack = home.demo.slack;

  return (
    <LandingPageShell locale={locale} path={PRODUCT_OVERVIEW}>
      <section aria-labelledby="product-hero" className={`${LANDING_FRAME} grid items-center gap-12 pt-10 pb-16 sm:pt-16 sm:pb-24 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] lg:gap-16`}>
        <div className="flex min-w-0 flex-col items-start gap-6">
          <p className={`text-sm font-semibold ${ACCENT.text}`}>{overview.kicker}</p>
          <h1 id="product-hero" className={LANDING_H1}>{keepWords(overview.title)}</h1>
          <p className={`max-w-[580px] text-pretty text-[17px] leading-[1.7] sm:text-[19px] ${MUTED}`}>{overview.body}</p>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            <EntryLink placement="hero" className={`h-[52px] px-7 text-base ${PRIMARY_BUTTON}`} start={home.start} openConsole={home.openConsole} arrow={false} />
            <a href="#ask" className={TEXT_LINK}>{home.seeMore} →</a>
          </div>
        </div>
        <Illustration scene="product" eager />
      </section>

      <Feature id="ask" title={overview.ask.title} body={overview.ask.body} muted>
        <SlackThreadStill locale={locale} copy={slack} scene={slack.scenes[0]} sample={home.demo.sample} />
      </Feature>

      <Feature
        id="tools"
        title={overview.tools.title}
        body={overview.tools.body}
        after={
          <>
            <Points items={overview.tools.points} />
            <a href={CONNECTOR_CATALOG_URL} className={`self-start ${TEXT_LINK}`}>{home.integrations.all} →</a>
          </>
        }
      >
        <div className="flex flex-col gap-3 rounded-xl border border-[#E5E5E5] bg-[#F7F7F7] p-5 sm:p-6">
          <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {INTEGRATIONS.map(([name, file]) => (
              <li key={name} className="flex min-w-0 items-center gap-2.5 rounded-xl border border-[#E5E5E5] bg-white px-3 py-3 text-[13.5px] font-medium">
                {/* eslint-disable-next-line @next/next/no-img-element -- tiny static icons from the OOMOL catalog */}
                <img src={`/brands/integrations/${file}`} alt="" width={24} height={24} className="size-6 shrink-0 object-contain" />
                <span className="truncate">{name}</span>
              </li>
            ))}
          </ul>
          <p className="flex flex-wrap gap-2 text-[13px]">
            <span className="rounded-full border border-[#1029D6]/25 bg-[#EEF1FD] px-3 py-1 font-medium text-[#1029D6]">{home.integrations.mcp}</span>
            <span className="rounded-full border border-[#1029D6]/25 bg-[#EEF1FD] px-3 py-1 font-medium text-[#1029D6]">{home.integrations.builtin}</span>
          </p>
        </div>
      </Feature>

      <section id="memory" aria-labelledby="product-memory" className="scroll-mt-16 bg-[#F7F7F7]">
        <div className={`${LANDING_FRAME} flex flex-col gap-12 ${LANDING_SECTION}`}>
          <div className="flex flex-wrap items-center gap-x-[72px] gap-y-12">
            <div className="flex min-w-0 flex-[1_1_340px] flex-col gap-5">
              <Illustration scene="library" className="max-w-60" />
              <h2 id="product-memory" className={LANDING_H2}>{keepWords(overview.memory.title)}</h2>
              <p className={`text-pretty text-[17px] leading-[1.75] ${MUTED}`}>{overview.memory.body}</p>
            </div>
            <div aria-hidden className="flex min-w-0 flex-[1.3_1_480px] flex-col gap-4 rounded-xl border border-[#E5E5E5] bg-white p-5 text-sm sm:p-6">
              <TeamMemoryCard memory={home.why.memory} />
              <span className="flex items-start gap-3">
                <SampleAvatar name="Ana" className="size-[34px] text-xs" />
                <span className={`${BUBBLE} bg-[#F2F2F2] leading-[1.55]`}>
                  <span className="text-[#1029D6]">@Setall</span> {overview.memory.ask}
                </span>
              </span>
            </div>
          </div>
          <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
              <p className="text-[17px] font-semibold">{overview.memory.playbooks}</p>
              <Link href={PLAYBOOKS_PATH} className="text-[15px] underline underline-offset-4 transition-colors hover:text-[#1029D6]">{shared.playbooks.all} →</Link>
            </div>
            <PlaybookCardList solutions={PRODUCT_PLAYBOOKS} locale={locale} readLabel={shared.playbooks.read} />
          </div>
        </div>
      </section>

      <Feature id="scheduled" title={overview.scheduled.title} body={overview.scheduled.body} after={<Points items={overview.scheduled.points} />}>
        <SlackThreadStill locale={locale} copy={slack} scene={slack.scenes[2]} sample={home.demo.sample} />
      </Feature>

      <Feature
        id="approvals"
        title={overview.approvals.title}
        body={overview.approvals.body}
        after={<Link href={SECURITY_PATH} className={`self-start ${TEXT_LINK}`}>{shared.menu.trust.menu} →</Link>}
        muted
      >
        <figure aria-label={home.trust.label} className="m-0 flex min-w-0 flex-col gap-[18px] rounded-xl border border-[#E5E5E5] bg-white p-5 text-sm sm:p-6">
          <span className={`self-end rounded-full border border-[#E5E5E5] bg-white px-2 py-0.5 text-xs ${SUBTLE}`}>{home.demo.sample}</span>
          <div className="flex items-start gap-3">
            <SampleAvatar name={home.trust.card.approver} className="size-[34px] text-xs" />
            <span className={`${BUBBLE} bg-[#F2F2F2] leading-[1.55]`}>
              <span className="text-[#1029D6]">@Setall</span> {home.trust.ask}
            </span>
          </div>
          <div className="flex items-start gap-3">
            <WakaMark aria-hidden className="size-[34px] shrink-0" />
            <span className="flex min-w-0 flex-col gap-1.5">
              <span className={`${BUBBLE} bg-[#EEF1FD] leading-[1.6]`}>{home.trust.answer}</span>
              <StillCard card={home.trust.card} ask={home.demo.ask} />
            </span>
          </div>
        </figure>
      </Feature>

      <section id="team" aria-labelledby="product-team" className="scroll-mt-16">
        <div className={`${LANDING_FRAME} flex flex-col gap-10 sm:gap-12 ${LANDING_SECTION}`}>
          <div className="grid items-center gap-8 lg:grid-cols-2">
            <div className="flex flex-col gap-5">
              <h2 id="product-team" className={LANDING_H2}>{keepWords(overview.team.title)}</h2>
            <p className={`text-pretty text-[17px] leading-[1.75] ${MUTED}`}>{overview.team.body}</p>
            </div>
            <JobCard card={overview.card} />
          </div>
          <div className="grid gap-10 md:grid-cols-2">
            {[overview.team.shared, overview.team.private].map((group) => (
              <div key={group.title} className="flex flex-col gap-4 border-t-2 border-[#111111] pt-5">
                <h3 className="text-[20px] font-bold sm:text-[22px]">{keepWords(group.title)}</h3>
                <Points items={group.items} />
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="solutions" aria-labelledby="product-solutions" className="scroll-mt-16 border-t border-[#E5E5E5]">
        <div className={`${LANDING_FRAME} flex flex-col gap-10 ${LANDING_SECTION}`}>
          <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-4">
            <div className="flex max-w-[720px] flex-col gap-3.5">
              <h2 id="product-solutions" className={LANDING_H2}>{keepWords(overview.solutions.title)}</h2>
              <p className={`text-pretty text-[17px] leading-[1.65] ${MUTED}`}>{overview.solutions.body}</p>
            </div>
            <Link href={PLAYBOOKS_PATH} className="text-[15px] underline underline-offset-4 transition-colors hover:text-[#1029D6]">{shared.playbooks.all} →</Link>
          </div>
          <SolutionCards solutions={solutions} open={shared.open} />
        </div>
      </section>

      <OpenSource copy={home.source} />
      <LandingFaq title={home.faq.title} items={overview.faq} surface="muted" />
      <LandingClosingCta title={home.cta.title} body={home.cta.body} start={home.start} openConsole={home.openConsole} />
    </LandingPageShell>
  );
}

/**
 * Waka's team profile: the name and a team tag, then its role, where it works, who uses it and when. A flat
 * 1px-bordered panel like the rest of the page. Static; the only picture on `/product` not taken from the homepage.
 */
function JobCard({ card }: { card: ProductMessages["overview"]["card"] }) {
  return (
    <figure aria-label={card.label} className="m-0 flex w-full max-w-[460px] min-w-0 flex-col justify-self-center overflow-hidden rounded-xl border border-[#E5E5E5] bg-white">
      {/* Wraps the tag under the name on a narrow phone instead of pushing it past the border. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-[#E5E5E5] px-5 py-5 sm:px-6">
        <WakaMark aria-hidden className="size-12 shrink-0 sm:size-14" />
        <span className="text-[26px] font-bold tracking-[-0.03em]">Setall</span>
        <span className="ml-auto shrink-0 bg-[#EEF1FD] px-2.5 py-1 text-xs font-medium text-[#1029D6]">{card.badge}</span>
      </div>
      <dl className="m-0 flex flex-col px-5 py-2 sm:px-6">
        {card.rows.map((row) => (
          <div key={row.k} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-4 border-b border-[#EDEDED] py-3 text-[14px] leading-[1.5] last:border-b-0">
            <dt className={SUBTLE}>{row.k}</dt>
            <dd className="m-0 font-medium">{row.v}</dd>
          </div>
        ))}
      </dl>
    </figure>
  );
}

/** A `/product` section: heading, body and anything after it on the left; its still sample on the right (below on narrow screens). */
function Feature({
  id,
  title,
  body,
  after,
  muted,
  children,
}: {
  id: string;
  title: string;
  body: string;
  after?: React.ReactNode;
  muted?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={`product-${id}`} className={`scroll-mt-16 ${muted ? "bg-[#F7F7F7]" : ""}`}>
      <div className={`${LANDING_FRAME} flex flex-wrap items-center gap-x-[72px] gap-y-12 ${LANDING_SECTION}`}>
        <div className="flex min-w-0 flex-[1_1_340px] flex-col gap-6">
          <h2 id={`product-${id}`} className={LANDING_H2}>{keepWords(title)}</h2>
          <p className={`text-pretty text-[17px] leading-[1.75] ${MUTED}`}>{body}</p>
          {after}
        </div>
        <div className="flex min-w-0 flex-[1.3_1_480px] flex-col">{children}</div>
      </div>
    </section>
  );
}

function Points({ items }: { items: readonly string[] }) {
  return (
    <ul className="flex flex-col gap-3.5">
      {items.map((item) => (
        <li key={item} className="flex gap-3 text-base leading-[1.65]">
          <Check aria-hidden className={`mt-[3px] size-5 shrink-0 ${ACCENT.text}`} strokeWidth={2.2} />
          {item}
        </li>
      ))}
    </ul>
  );
}

/** `/solutions/<page>`: one audience, with a Slack sample whose spreadsheet opens in place, the tasks it hands over (linking to their pages), relevant playbooks, why, setup and FAQ. */
export async function SolutionPageView({ locale, page }: { locale: Locale; page: SolutionPageId }) {
  const { landing: home, product } = await getLandingMessages();
  const { shared, solutions } = product;
  const copy = solutions[page];
  const audiencePlaybooks = skillSolutionsForAudience(page);

  return (
    <LandingPageShell locale={locale} path={solutionHref(page)}>
      <Hero
        kicker={<p className={`text-sm font-semibold ${ACCENT.text}`}>{shared.menu.solutions} · {copy.menu}</p>}
        title={copy.title}
        body={copy.body}
        page={page}
        shared={shared}
        channels={home.hero.badge}
        start={home.start}
        openConsole={home.openConsole}
        more={{ href: "#jobs", label: home.seeMore }}
      />

      <section id="jobs" aria-labelledby="solution-jobs" className="scroll-mt-16 bg-[#F7F7F7]">
        <div className={`${LANDING_FRAME} flex flex-col gap-10 ${LANDING_SECTION}`}>
          <div className="grid items-center gap-8 lg:grid-cols-2">
            <div>
              <h2 id="solution-jobs" className={LANDING_H2}>{keepWords(copy.jobs.title)}</h2>
              <Illustration scene="team" className="mt-4 hidden max-w-72 lg:block" />
            </div>
            <SlackSheetSample sample={copy.sample} sampleTag={shared.sample} />
          </div>
          <ul className="grid gap-4 md:grid-cols-2">
            {copy.jobs.items.map((job) => (
              <li key={job.h} className="flex">
                {/* A task this page itself covers (the e-commerce page's reports) is a plain card, not a link to itself. */}
                {job.href === solutionHref(page) ? (
                  <span className="flex w-full flex-col gap-2.5 rounded-xl border border-[#E5E5E5] bg-white p-6 sm:p-8">
                    <span className="text-[21px] font-bold">{job.h}</span>
                    <span className={LANDING_BODY}>{job.b}</span>
                  </span>
                ) : (
                  <Link href={job.href} className="group flex w-full flex-col gap-2.5 rounded-xl border border-[#E5E5E5] bg-white p-6 transition-colors hover:border-[#BDBDBD] hover:bg-[#FBFBFB] sm:p-8">
                    <span className="text-[21px] font-bold">{job.h}</span>
                    <span className={LANDING_BODY}>{job.b}</span>
                    <span className="mt-auto pt-2 text-[15px] underline underline-offset-4 group-hover:text-[#1029D6]">{jobLinkLabel(job.href, solutions, locale)} →</span>
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </div>
      </section>

      {audiencePlaybooks.length > 0 ? (
        <section id="playbooks" aria-labelledby="solution-playbooks" className="scroll-mt-16 border-b border-[#E5E5E5] bg-white">
          <div className={`${LANDING_FRAME} flex flex-col gap-10 ${LANDING_SECTION}`}>
            <h2 id="solution-playbooks" className={LANDING_H2}>{keepWords(shared.playbooks.title)}</h2>
            <PlaybookCardList solutions={audiencePlaybooks} locale={locale} readLabel={shared.playbooks.read} />
          </div>
        </section>
      ) : null}

      <section aria-labelledby="solution-why">
        <div className={`${LANDING_FRAME} flex flex-col gap-10 sm:gap-12 ${LANDING_SECTION}`}>
          <h2 id="solution-why" className={LANDING_H2}>{keepWords(copy.why.title)}</h2>
          <div className="grid gap-10 md:grid-cols-3">
            {copy.why.items.map((item, index) => (
              <div key={item.h} className="flex flex-col gap-3 border-t-2 border-[#111111] pt-5">
                <p className={`text-sm font-semibold tabular-nums ${ACCENT.text}`}>{String(index + 1).padStart(2, "0")}</p>
                <h3 className="text-[20px] font-bold sm:text-[22px]">{keepWords(item.h)}</h3>
                <p className={LANDING_BODY}>{item.b}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <Steps shared={shared} />
      <LandingFaq title={home.faq.title} items={copy.faq} />

      <section aria-labelledby="solution-more" className="border-t border-[#E5E5E5]">
        <div className={`${LANDING_FRAME} flex flex-col gap-10 ${LANDING_SECTION}`}>
          <h2 id="solution-more" className={LANDING_H2}>{keepWords(shared.alsoFor)}</h2>
          <SolutionCards solutions={solutions} open={shared.open} except={page} />
        </div>
      </section>

      <LandingClosingCta title={shared.cta.title} body={shared.cta.body} start={home.start} openConsole={home.openConsole} />
    </LandingPageShell>
  );
}

/** Title, body, entry buttons and the chat apps (with the homepage's logos and words) on the left; a scene from the team's work on the right. */
function Hero({
  kicker,
  title,
  body,
  page,
  shared,
  channels,
  start,
  openConsole,
  more,
}: {
  kicker: React.ReactNode;
  title: string;
  body: string;
  page: SolutionPageId;
  shared: ProductSharedCopy;
  /** Localized chat apps line for the solution hero. */
  channels: string;
  start: string;
  openConsole: string;
  more: { href: string; label: string };
}) {
  return (
    <section aria-labelledby="page-hero" className={`${LANDING_FRAME} grid items-center gap-12 pt-10 pb-16 sm:pt-16 sm:pb-24 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)] lg:gap-16`}>
      <div className="flex min-w-0 flex-col items-start gap-6">
        {kicker}
        <h1 id="page-hero" className={LANDING_H1}>{keepWords(title)}</h1>
        <p className={`max-w-[560px] text-pretty text-[17px] leading-[1.7] sm:text-[19px] ${MUTED}`}>{body}</p>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <EntryLink placement="hero" className={`h-[52px] px-7 text-base ${PRIMARY_BUTTON}`} start={start} openConsole={openConsole} arrow={false} />
          <a href={more.href} className="text-base underline underline-offset-4 transition-colors hover:text-[#1029D6]">{more.label} →</a>
        </div>
        <div className="flex flex-col gap-2 text-sm">
          <p className={`inline-flex max-w-full items-center gap-2.5 self-start rounded-full border border-[#E5E5E5] py-1.5 pr-3.5 pl-2 ${MUTED}`}>
            <span className="flex shrink-0 gap-1">
              {SURFACES.map((id) => (
                <ChannelLogo key={id} id={id} className="size-5" />
              ))}
            </span>
            <span className="min-w-0">{channels}</span>
          </p>
          <p className={`text-[13px] ${SUBTLE}`}>{shared.whatsappMarkets}</p>
        </div>
      </div>
      <Illustration eager scene={page} />
    </section>
  );
}

/** From message to result: the three setup steps every audience page shares. */
function Steps({ shared }: { shared: ProductSharedCopy }) {
  return (
    <section id="start" aria-labelledby="page-steps" className="scroll-mt-16 bg-[#F7F7F7]">
      <div className={`${LANDING_FRAME} flex flex-col gap-10 sm:gap-12 ${LANDING_SECTION}`}>
        <h2 id="page-steps" className={LANDING_H2}>{keepWords(shared.steps.title)}</h2>
        <ol className="grid gap-10 md:grid-cols-3">
          {shared.steps.items.map((step, index) => (
            <li key={step.h} className="flex flex-col gap-3 border-t-2 border-[#111111] pt-5">
              <span className={`text-sm font-semibold tabular-nums ${ACCENT.text}`}>{String(index + 1).padStart(2, "0")}</span>
              <h3 className="text-[20px] font-bold">{keepWords(step.h)}</h3>
              <p className={LANDING_BODY}>{step.b}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

/** The name of the page a task card links to: the playbook's title, or the audience page's menu name. */
function jobLinkLabel(href: `/solutions/${string}`, solutions: ProductMessages["solutions"], locale: Locale): string {
  const slug = href.slice("/solutions/".length);
  return (SOLUTION_PAGES as readonly string[]).includes(slug) ? solutions[slug as SolutionPageId].menu : (skillSolutionOf(slug)?.locales[locale].title ?? slug);
}

function SolutionCards({ solutions, open, except }: { solutions: ProductMessages["solutions"]; open: string; except?: SolutionPageId }) {
  const shown = SOLUTION_PAGES.filter((page) => page !== except);
  return (
    <ul className={`grid gap-4 ${shown.length === 3 ? "md:grid-cols-3" : "md:grid-cols-2"}`}>
      {shown.map((page) => (
        <li key={page} className="flex">
          <Link href={solutionHref(page)} className="group flex w-full flex-col gap-2.5 rounded-xl border border-[#E5E5E5] bg-white p-6 transition-colors hover:border-[#BDBDBD] hover:bg-[#FBFBFB] sm:p-7">
            <span className="text-[20px] font-bold">{solutions[page].menu}</span>
            <span className={LANDING_BODY}>{solutions[page].blurb}</span>
            <span className="mt-auto pt-2 text-[15px] underline underline-offset-4 group-hover:text-[#1029D6]">{open} →</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
