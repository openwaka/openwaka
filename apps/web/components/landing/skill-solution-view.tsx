import { Illustration, TaskArt } from "@/components/landing/illustration";
import Image from "next/image";
import { MessageCircle } from "lucide-react";
import { EntryLink } from "@/components/landing/entry-link";
import { keepWords } from "@/components/landing/keep-words";
import {
  InlineCodeText,
  LANDING_BODY,
  LANDING_FRAME,
  LANDING_H1,
  LANDING_H2,
  LANDING_SECTION,
  LandingClosingCta,
  LandingFaq,
  LandingPageShell,
  PlaybookCardList,
  SampleResultTable,
} from "@/components/landing/landing-primitives";
import { getLandingMessages } from "@/components/landing/messages";
import { ACCENT, MUTED, PRIMARY_BUTTON } from "@/components/landing/palette";
import { Link } from "@/i18n/navigation";
import { SOLUTION_PAGES, solutionHref } from "@/lib/landing-path";
import type { Locale } from "@/lib/locale";
import { skillChatHref } from "@/lib/skill-showcase";
import { SKILL_SOLUTIONS, skillSolutionHref, type SkillSolution } from "@/lib/skill-solutions";

/**
 * `/solutions/<skill>`: generated directly from `skills/<slug>/solution.md`.
 * Follows the exact visual language of `/product/<page>` and `/solutions/<audience>`:
 * a matching task illustration in the hero,
 * followed by the deliverable report table, problem, steps, clickable prompts, FAQ and closing CTA.
 */
export async function SkillSolutionPageView({ locale, solution }: { locale: Locale; solution: SkillSolution }) {
  const { landing: home, product } = await getLandingMessages();
  const { shared, solutions } = product;
  const copy = solution.locales[locale];
  const primaryPrompt = copy.prompts[0];
  const primaryChatTarget = skillChatHref(solution.slug, primaryPrompt);
  // Up to six other playbooks (two full rows), those sharing an audience with this one first.
  const sharedAudiences = (other: SkillSolution) => other.audiences.filter((audience) => solution.audiences.includes(audience)).length;
  const otherPlaybooks = SKILL_SOLUTIONS.filter((other) => other.slug !== solution.slug)
    .map((other, index) => ({ other, index }))
    .sort((a, b) => sharedAudiences(b.other) - sharedAudiences(a.other) || a.index - b.index)
    .map(({ other }) => other)
    .slice(0, 6);
  const relatedAudiences = solution.audiences.length > 0 ? solution.audiences : SOLUTION_PAGES;

  return (
    <LandingPageShell locale={locale} path={skillSolutionHref(solution.slug)}>
      <article>
        {/* Hero: big black title, tagline, and primary cobalt CTA on the left; task illustration on the right. */}
        <section
          aria-labelledby="skill-hero"
          className={`${LANDING_FRAME} grid items-center gap-12 pt-10 pb-16 sm:pt-16 sm:pb-24 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)] lg:gap-16`}
        >
          <div className="flex min-w-0 flex-col items-start gap-6">
            <Link href="/playbooks" className="font-semibold text-[#142cc6]">← {shared.playbooks.all}</Link>
            <h1 id="skill-hero" className={LANDING_H1}>{keepWords(copy.title)}</h1>
            <p className={`max-w-[560px] text-pretty text-[17px] leading-[1.7] sm:text-[19px] ${MUTED}`}>{copy.tagline}</p>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
              <EntryLink
                placement="hero"
                playbookCategory={solution.category}
                target={primaryChatTarget}
                className={`h-[52px] px-7 text-base ${PRIMARY_BUTTON}`}
                start={copy.cta.label}
                openConsole={copy.cta.label}
                arrow={false}
              />
              <a href="#what-you-get" className="text-base underline underline-offset-4 transition-colors hover:text-[#1029D6]">
                {shared.playbooks.seeDeliverable} →
              </a>
            </div>
          </div>

          <TaskArt slug={solution.slug} category={solution.category} eager />
        </section>

        {/* What you get: report table reusing the /product/<page> table structure, plus any optional images. */}
        {copy.whatYouGet.table ? (
          <SampleResultTable
            id="what-you-get"
            headingId="skill-what-you-get"
            title={copy.whatYouGet.heading}
            body={copy.whatYouGet.paragraphs}
            columns={copy.whatYouGet.table.columns}
            rows={copy.whatYouGet.table.rows}
            surface="muted"
            after={
              copy.whatYouGet.images.length > 0 ? (
                <div className={`grid gap-6 ${copy.whatYouGet.images.length > 1 ? "lg:grid-cols-2" : ""}`}>
                  {copy.whatYouGet.images.map((image) => (
                    <figure key={image.src} className="m-0 flex flex-col gap-3">
                      <div className="overflow-hidden rounded-xl border border-[#E5E5E5] bg-white">
                        <Image
                          src={image.src}
                          alt={image.alt}
                          width={1536}
                          height={1024}
                          sizes="(min-width: 1024px) 560px, 100vw"
                          className="block h-auto w-full"
                        />
                      </div>
                      {image.caption ? <figcaption className={`text-[13.5px] leading-[1.55] ${MUTED}`}>{image.caption}</figcaption> : null}
                    </figure>
                  ))}
                </div>
              ) : null
            }
          />
        ) : null}

        {/* The problem / Who it is for: reuses SolutionPageView's 3-column hairline editorial grid. */}
        <section aria-labelledby="skill-problem" className="bg-white">
          <div className={`${LANDING_FRAME} flex flex-col gap-10 sm:gap-12 ${LANDING_SECTION}`}>
            <div className="grid items-center gap-8 md:grid-cols-[1fr_32%]">
              <div className="flex max-w-[720px] flex-col gap-4">
              <h2 id="skill-problem" className={LANDING_H2}>{keepWords(copy.problem.heading)}</h2>
              {copy.problem.paragraphs.map((paragraph, index) => (
                <p key={index} className={`text-pretty text-[17px] leading-[1.65] ${MUTED}`}>
                  <InlineCodeText text={paragraph} />
                </p>
              ))}
              </div>
              <Illustration scene={solution.category} className="mx-auto max-w-80" />
            </div>
            {copy.problem.points.length > 0 ? (
              <div className={`grid gap-10 ${copy.problem.points.length === 2 ? "md:grid-cols-2" : "md:grid-cols-3"}`}>
                {copy.problem.points.map((point, index) => (
                  <div key={point.h || index} className="flex flex-col gap-3 border-t-2 border-[#111111] pt-5">
                    {point.h ? <h3 className="text-[20px] font-bold sm:text-[22px]">{keepWords(point.h)}</h3> : null}
                    <p className={LANDING_BODY}>{point.b}</p>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </section>

        {/* How it works: numbered 3-4 step sequence reusing product-view's Steps visual language. */}
        <section aria-labelledby="skill-steps" className="bg-[#F7F7F7]">
          <div className={`${LANDING_FRAME} flex flex-col gap-10 sm:gap-12 ${LANDING_SECTION}`}>
            <h2 id="skill-steps" className={LANDING_H2}>{keepWords(copy.howItWorks.heading)}</h2>
            <ol className={`grid gap-10 ${copy.howItWorks.steps.length === 4 ? "md:grid-cols-2 lg:grid-cols-4" : "md:grid-cols-3"}`}>
              {copy.howItWorks.steps.map((step, index) => (
                <li key={step.title} className="flex flex-col gap-3 border-t-2 border-[#111111] pt-5">
                  <span className={`text-sm font-semibold tabular-nums ${ACCENT.text}`}>{String(index + 1).padStart(2, "0")}</span>
                  <h3 className="text-[20px] font-bold">{keepWords(step.title)}</h3>
                  <p className={LANDING_BODY}>{step.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* Example prompts: reuses /product/<page>'s hairline prompt list, wired directly into OpenWaka chat. */}
        <section aria-labelledby="skill-prompts" className="bg-white">
          <div className={`${LANDING_FRAME} flex flex-col gap-10 ${LANDING_SECTION}`}>
            <h2 id="skill-prompts" className={LANDING_H2}>{keepWords(shared.playbooks.promptsTitle)}</h2>
            <ul className="border-t-2 border-[#111111]">
              {copy.prompts.map((prompt) => (
                <li key={prompt} className="border-b border-[#E5E5E5]">
                  <EntryLink
                    preserveContent
                    placement="hero"
                    playbookCategory={solution.category}
                    target={skillChatHref(solution.slug, prompt)}
                    className="group flex items-start justify-between gap-6 py-5 text-[17px] leading-[1.5] transition-colors hover:text-[#1029D6] sm:text-[19px]"
                  >
                    <span className="flex items-start gap-4">
                      <MessageCircle aria-hidden className={`mt-1 size-5 shrink-0 ${ACCENT.text}`} strokeWidth={1.8} />
                      <span>{prompt}</span>
                    </span>
                    <span aria-hidden className="mt-0.5 shrink-0 text-[#5E5E5E] transition-colors group-hover:text-[#1029D6]">→</span>
                  </EntryLink>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* FAQ + related solutions */}
        <LandingFaq title={home.faq.title} items={copy.faq} surface="muted" />

        <section aria-labelledby="skill-more" className="border-t border-[#E5E5E5] bg-white">
          <div className={`${LANDING_FRAME} flex flex-col gap-8 ${otherPlaybooks.length > 0 ? LANDING_SECTION : "py-10 sm:py-12"}`}>
            {otherPlaybooks.length > 0 ? (
              <>
                <h2 id="skill-more" className={LANDING_H2}>{keepWords(shared.playbooks.title)}</h2>
                <PlaybookCardList solutions={otherPlaybooks} locale={locale} readLabel={shared.playbooks.read} />
              </>
            ) : (
              <h2 id="skill-more" className="sr-only">{keepWords(shared.forWho)}</h2>
            )}
            <p className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[15px]">
              <span className="font-semibold">{shared.forWho}</span>
              {relatedAudiences.map((audience) => (
                <Link key={audience} href={solutionHref(audience)} className="underline underline-offset-4 transition-colors hover:text-[#1029D6]">
                  {solutions[audience].menu}
                </Link>
              ))}
            </p>
          </div>
        </section>

        <LandingClosingCta
          title={copy.cta.heading}
          body={copy.cta.body}
          start={copy.cta.label}
          openConsole={copy.cta.label}
          playbookCategory={solution.category}
          target={primaryChatTarget}
        />
      </article>
    </LandingPageShell>
  );
}
