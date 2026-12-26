import { Illustration } from "@/components/landing/illustration";
import { FilterTabsGrid } from "@/components/landing/filter-tabs-grid";
import { keepWords } from "@/components/landing/keep-words";
import { LANDING_FRAME, LANDING_H1, LandingClosingCta, LandingPageShell, PlaybookCoverCard } from "@/components/landing/landing-primitives";
import { getLandingMessages } from "@/components/landing/messages";
import { MUTED } from "@/components/landing/palette";
import { PLAYBOOKS_PATH } from "@/lib/landing-path";
import type { Locale } from "@/lib/locale";
import { groupByPlaybookCategory, PLAYBOOK_CATEGORY_COPY } from "@/lib/skill-categories";
import { SKILL_SOLUTIONS } from "@/lib/skill-solutions";

/**
 * `/playbooks`: every skill playbook as a cover card, grouped by category (lib/skill-categories.ts) and filtered by the
 * category tabs. Same visual language as the Product and Solutions pages.
 */
export async function PlaybookLibraryView({ locale }: { locale: Locale }) {
  const { landing: home, product } = await getLandingMessages();
  const { shared } = product;
  const { library } = shared.playbooks;
  const groups = groupByPlaybookCategory(SKILL_SOLUTIONS);

  return (
    <LandingPageShell locale={locale} path={PLAYBOOKS_PATH}>
      <section aria-labelledby="playbooks-title" className={`${LANDING_FRAME} flex flex-col gap-12 pt-10 pb-16 sm:pt-16 sm:pb-24`}>
        <div className="grid items-center gap-5 md:grid-cols-[1fr_32%]">
          <div className="flex flex-col gap-6">
            <h1 id="playbooks-title" className={LANDING_H1}>{keepWords(library.title)}</h1>
            <p className={`max-w-[680px] text-pretty text-[17px] leading-[1.7] sm:text-[19px] ${MUTED}`}>{library.body}</p>
          </div>
          <Illustration scene="library" eager className="mx-auto max-w-80 max-md:max-w-52" />
        </div>
        <FilterTabsGrid
          label={library.filter}
          allLabel={library.all}
          tabs={groups.map(({ category }) => ({ id: category, label: PLAYBOOK_CATEGORY_COPY[category][locale].label, note: PLAYBOOK_CATEGORY_COPY[category][locale].blurb }))}
          items={groups.flatMap(({ category, items }) =>
            items.map((solution) => {
              const copy = solution.locales[locale];
              return {
                key: solution.slug,
                tab: category,
                node: (
                  <PlaybookCoverCard
                    solution={solution}
                    eyebrow={PLAYBOOK_CATEGORY_COPY[category][locale].label}
                    title={copy.title}
                    blurb={copy.blurb}
                  />
                ),
              };
            }),
          )}
        />
      </section>
      <LandingClosingCta title={shared.cta.title} body={shared.cta.body} start={home.start} openConsole={home.openConsole} />
    </LandingPageShell>
  );
}
