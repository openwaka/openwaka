import { Illustration, TaskArt } from "@/components/landing/illustration";
import { Plus } from "lucide-react";
import { LandingFooter } from "@/components/landing/channel-links";
import { EntryLink } from "@/components/landing/entry-link";
import { keepWords } from "@/components/landing/keep-words";
import { LandingNav } from "@/components/landing/landing-nav";
import { getLandingMessages } from "@/components/landing/messages";
import { LANDING_FRAME, MUTED, SUBTLE } from "@/components/landing/palette";
import { navMenus } from "@/components/landing/product-nav";
import type { PublicPath } from "@/i18n/metadata";
import { Link } from "@/i18n/navigation";
import type { Locale } from "@/lib/locale";
import { skillSolutionHref, type SkillSolution } from "@/lib/skill-solutions";
import { getLocale } from "next-intl/server";
import { applicationRequired } from "@/lib/early-access-config";
import { EARLY_ACCESS_COPY } from "@/components/landing/early-access-copy";
import { localePrefix } from "@/i18n/routing";

export { LANDING_FRAME };
export const LANDING_H1 = "text-[40px] leading-[1.05] font-bold tracking-[-0.045em] sm:text-[60px] lg:text-[64px]";
export const LANDING_H2 = "text-[30px] leading-[1.15] font-bold tracking-[-0.03em] sm:text-[44px]";
export const LANDING_SECTION = "py-16 sm:py-28";
export const LANDING_BODY = `text-pretty text-[15.5px] leading-[1.75] ${MUTED}`;
const LANDING_SAMPLE_TAG = `shrink-0 rounded-full border border-[#E5E5E5] bg-white px-2 py-0.5 text-xs ${SUBTLE}`;

/** Shared light public page wrapper: sticky header, main landmark, and localized footer (language links for `locales`). */
export async function LandingPageShell({
  locale,
  path,
  locales,
  children,
}: {
  locale: Locale;
  path: PublicPath;
  locales?: readonly Locale[];
  children: React.ReactNode;
}) {
  const { landing, product } = await getLandingMessages();
  return (
    <div className="editorial min-h-svh overflow-x-clip [color-scheme:light] selection:bg-[#1029D6]/15">
      <LandingNav copy={landing} locale={locale} menus={navMenus(product, locale, landing.nav)} locales={locales} />
      <main>{children}</main>
      <LandingFooter locale={locale} path={path} locales={locales} />
    </div>
  );
}

/** Render inline backtick spans (e.g., filenames) inside short landing paragraphs without adding a Markdown runtime. */
export function InlineCodeText({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`)/g);
  return (
    <>
      {parts.map((part, index) =>
        part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
          <code key={index} className="font-mono text-[0.92em] text-[#111111]">
            {part.slice(1, -1)}
          </code>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </>
  );
}

/**
 * Deliverable/report table section: title, lead copy, optional tag, and a 1px-bordered white table that scrolls horizontally on phones.
 * Shared between `/product/<page>` and `/solutions/<skill>`.
 */
export function SampleResultTable({
  id = "result",
  headingId = "page-result",
  title,
  body,
  sampleLabel,
  columns,
  rows,
  surface = "muted",
  after,
}: {
  id?: string;
  headingId?: string;
  title: string;
  body: string | readonly string[];
  sampleLabel?: string;
  columns: readonly string[];
  rows: readonly (readonly string[])[];
  surface?: "white" | "muted";
  after?: React.ReactNode;
}) {
  const paragraphs = typeof body === "string" ? [body] : body;
  return (
    <section id={id} aria-labelledby={headingId} className={`scroll-mt-16 ${surface === "muted" ? "bg-[#F7F7F7]" : "bg-white"}`}>
      <div className={`${LANDING_FRAME} flex flex-col gap-8 ${LANDING_SECTION}`}>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex max-w-[680px] flex-col gap-3.5">
            <h2 id={headingId} className={LANDING_H2}>{keepWords(title)}</h2>
            {paragraphs.map((paragraph, index) => (
              <p key={index} className={`text-pretty text-[17px] leading-[1.65] ${MUTED}`}>
                <InlineCodeText text={paragraph} />
              </p>
            ))}
          </div>
          {sampleLabel ? <span className={LANDING_SAMPLE_TAG}>{sampleLabel}</span> : null}
        </div>
        <div className="overflow-x-auto rounded-xl border border-[#E5E5E5] bg-white">
          <table className="w-full min-w-[620px] border-collapse text-left text-[14.5px] tabular-nums">
            <thead>
              <tr className="bg-[#FBFBFB]">
                {columns.map((column) => (
                  <th key={column} scope="col" className="border-b border-[#E5E5E5] px-4 py-3 font-semibold whitespace-nowrap">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr key={`${row[0] ?? rowIndex}-${rowIndex}`} className="border-b border-[#EDEDED] last:border-b-0">
                  {row.map((cell, index) => (
                    <td
                      key={index}
                      className={`px-4 py-3.5 ${index === 0 ? "font-medium whitespace-nowrap text-[#111111]" : MUTED} ${/\.(md|csv|xlsx)$/i.test(cell) ? "font-mono text-[13.5px] whitespace-nowrap" : ""}`}
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {after}
      </div>
    </section>
  );
}

/** FAQ as native `<details>`/`<summary>`: every answer is in the HTML and paired with `FAQPage` JSON-LD. */
export function LandingFaq({
  title,
  items,
  surface = "white",
}: {
  title: string;
  items: readonly { q: string; a: string }[];
  surface?: "white" | "muted";
}) {
  return (
    <section id="faq" aria-labelledby="page-faq" className={`scroll-mt-16 ${surface === "muted" ? "bg-[#F7F7F7]" : "bg-white"}`}>
      <div className={`${LANDING_FRAME} grid gap-x-16 gap-y-8 ${LANDING_SECTION} lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]`}>
        <div>
          <h2 id="page-faq" className={LANDING_H2}>{keepWords(title)}</h2>
          <Illustration scene="support" className="hidden max-w-56 lg:block" />
        </div>
        <div className="border-t-2 border-[#111111]">
          {items.map((item, index) => (
            <details name="faq" open={index === 0} key={item.q} className="group border-b border-[#E5E5E5]">
              <summary className="flex cursor-pointer list-none items-start justify-between gap-6 py-5 text-[16px] font-semibold [&::-webkit-details-marker]:hidden">
                {item.q}
                <Plus aria-hidden className="mt-0.5 size-5 shrink-0 text-[#5E5E5E] transition-transform group-open:rotate-45" strokeWidth={1.6} />
              </summary>
              <p className={`-mt-1 max-w-[680px] pb-6 text-pretty text-[15.5px] leading-[1.75] ${MUTED}`}>{item.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

/** Grid of flat, rounded 1px-bordered skill solution article cards for audience pages and related sections. */
export function PlaybookCardList({
  solutions,
  locale,
  readLabel,
}: {
  solutions: readonly SkillSolution[];
  locale: Locale;
  readLabel: string;
}) {
  if (solutions.length === 0) return null;
  const cols = solutions.length === 1 ? "max-w-[640px]" : solutions.length === 2 ? "md:grid-cols-2" : "md:grid-cols-3";
  return (
    <ul className={`grid gap-4 ${cols}`}>
      {solutions.map((solution) => {
        const loc = solution.locales[locale];
        return (
          <li key={solution.slug} className="flex">
            <Link href={skillSolutionHref(solution.slug)} className="group flex w-full flex-col gap-3 rounded-xl border border-[#E5E5E5] bg-white p-6 transition-colors hover:border-[#BDBDBD] hover:bg-[#FBFBFB] sm:p-8">
              <div className="max-w-44">
                <TaskArt slug={solution.slug} category={solution.category} />
              </div>
              <span className="text-[20px] font-bold">{loc.title}</span>
              <span className={LANDING_BODY}>{loc.tagline}</span>
              <span className={`text-[13.5px] ${SUBTLE}`}>{loc.deliverable}</span>
              <span className="mt-auto pt-2 text-[15px] underline underline-offset-4 group-hover:text-[#1029D6]">{readLabel} →</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * A playbook as a picture card: its cover in a flat 1px frame, then a small grey line (its category), the title and one
 * line on what it does. The whole card links to the playbook; the cover is decoration, so it has no alt text.
 */
export function PlaybookCoverCard({ solution, eyebrow, title, blurb }: { solution: SkillSolution; eyebrow: string; title: string; blurb: string }) {
  return (
    <Link href={skillSolutionHref(solution.slug)} className="group flex flex-col items-start">
      <span className="task-cover">
        <TaskArt slug={solution.slug} category={solution.category} />
      </span>
      <span className={`mb-1.5 text-[13px] ${SUBTLE}`}>{eyebrow}</span>
      <h2 className="text-[20px] leading-[1.3] font-bold tracking-[-0.01em] transition-colors group-hover:text-[#1029D6]">{keepWords(title)}</h2>
      <span className={`mt-1.5 text-pretty text-[15px] leading-[1.7] ${MUTED}`}>{blurb}</span>
    </Link>
  );
}

/** The black closing call to action, shared across Product, Solutions, and Skill Solution pages. */
export async function LandingClosingCta({
  title,
  body,
  start,
  openConsole,
  target,
  playbookCategory,
  secondary,
}: {
  title: string;
  body: string;
  start: string;
  openConsole: string;
  target?: string;
  playbookCategory?: SkillSolution["category"];
  secondary?: { href: string; label: string };
}) {
  if (applicationRequired()) {
    const locale = await getLocale() as Locale;
    const copy = EARLY_ACCESS_COPY[locale];
    return <section aria-labelledby="page-cta" className="night-sky access-closing">
      <div>
        <h2 id="page-cta">{keepWords(copy.closingTitle)}</h2>
        <p>{copy.closingBody}</p>
        <EntryLink ticket placement="bottom" target={target} playbookCategory={playbookCategory} className="bg-white text-[#101952]" start={start} openConsole={openConsole} />
        <a className="access-explore" href={`${localePrefix(locale)}/#channels`}>{copy.explore}</a>
      </div>
    </section>;
  }
  return (
    <section aria-labelledby="page-cta" className="night-sky">
      <div>
        <h2 id="page-cta">{keepWords(title)}</h2>
        <p>{body}</p>
        <div className="flex flex-wrap justify-center gap-3">
          <EntryLink placement="bottom" target={target} playbookCategory={playbookCategory} className="bg-white text-[#101952]"
            start={start} openConsole={openConsole} />
          {secondary ? <a href={secondary.href}>{secondary.label}</a> : null}
        </div>
      </div>
    </section>
  );
}
