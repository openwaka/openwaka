import { EntryLink } from "@/components/landing/entry-link";
import { SlackSheetSample } from "@/components/landing/demo-slack";
import { Illustration } from "@/components/landing/illustration";
import { keepWords } from "@/components/landing/keep-words";
import { TaskExplorer } from "@/components/landing/task-explorer";
import { LANDING_FRAME, PRIMARY_BUTTON } from "@/components/landing/palette";
import type { ProductMessages } from "@/components/landing/product-copy";
import { Link } from "@/i18n/navigation";
import { SOLUTION_PAGES, solutionHref } from "@/lib/landing-path";

export function TeamExamples({ product, action }: { product: ProductMessages; action: string }) {
  return (
    <section className={`${LANDING_FRAME} py-16 sm:py-24`} aria-labelledby="teams">
      <h2 id="teams" className="mb-8 text-center">{keepWords(product.overview.solutions.title)}</h2>
      <TaskExplorer label={product.shared.menu.byRole} examples={SOLUTION_PAGES.map((page) => {
        const team = product.solutions[page];
        return {
          label: team.menu,
          content: (
            <div className="grid items-center gap-8 rounded-3xl border border-[#dcd6c9] bg-[#f6efdf] p-5 sm:p-10 lg:grid-cols-[.8fr_1.2fr] lg:gap-16 lg:p-14">
              <div className="flex flex-col items-start gap-4">
                <Illustration scene={page} className="max-w-64" />
                <h3 className="text-2xl leading-tight font-semibold tracking-tight sm:text-3xl">{keepWords(team.title)}</h3>
                <p className="text-[#575649]">{team.blurb}</p>
                <div className="flex flex-wrap items-center gap-5">
                  <EntryLink placement="use_cases" target={`/chat?prompt=${encodeURIComponent(team.tryPrompt)}`}
                    className={`${PRIMARY_BUTTON} h-11 px-5`}>{action} →</EntryLink>
                  <Link href={solutionHref(page)} className="text-sm font-semibold underline-offset-4 hover:underline">{team.menu} ↗</Link>
                </div>
              </div>
              <SlackSheetSample sample={team.sample} sampleTag={product.shared.sample} />
            </div>
          ),
        };
      })} />
    </section>
  );
}
