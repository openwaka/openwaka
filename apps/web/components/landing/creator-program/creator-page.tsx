import "./creator.css";
import { ArrowUpRight } from "lucide-react";
import { TaskArt } from "@/components/landing/illustration";
import { LandingFaq, LandingPageShell } from "@/components/landing/landing-primitives";
import { PRIMARY_BUTTON } from "@/components/landing/palette";
import type { Locale } from "@/lib/locale";
import { RewardCalculator } from "./calculator";
import { creditSteps, reachSteps, type CreatorCopy } from "./post";

type Props = { copy: CreatorCopy; locale: Locale; formUrl?: string };

export function CreatorPage({ copy: c, locale, formUrl }: Props) {
  const format = new Intl.NumberFormat(locale).format;
  const promise = c.promise.replace("{min}", format(reachSteps.YouTube[0]))
    .replace("{first}", format(creditSteps[0])).replace("{max}", format(creditSteps[creditSteps.length - 1]));

  return (
    <LandingPageShell path="/creator-program" locale={locale}>
      <section className="page-width cp-hero" aria-labelledby="cp-headline">
        <div>
          <p className="cp-kicker">{c.program}</p>
          <h1 id="cp-headline">{c.title} <em className="block text-[var(--blue)] [&:lang(zh)]:not-italic">{c.accent}</em></h1>
          <p className="cp-lead">{promise}</p>
          {formUrl ? (
            <a className={PRIMARY_BUTTON + " min-h-13 px-7"} href={formUrl} target="_blank" rel="noopener noreferrer" aria-describedby="cp-form-note">
              {c.submit}<ArrowUpRight size={19} aria-hidden />
            </a>
          ) : (
            <button className={PRIMARY_BUTTON + " min-h-13 px-7 disabled:cursor-not-allowed disabled:opacity-55"} type="button" disabled>
              {c.submit}<ArrowUpRight size={19} aria-hidden />
            </button>
          )}
          <p className="cp-form-note" id="cp-form-note">{formUrl ? c.formNote : c.closed}</p>
        </div>
        <TaskArt slug="influencer-outreach" category="ads-social" eager />
      </section>
      <section className="paper-tint" aria-label={c.how}>
        <ol className="page-width cp-steps">
          {c.steps.map(({ title, body }, index) => (
            <li key={title}>
              <span aria-hidden="true">0{index + 1}</span>
              <div><h2>{title}</h2><p>{body}</p></div>
            </li>
          ))}
        </ol>
      </section>
      <RewardCalculator copy={c.rewards} locale={locale} />
      <LandingFaq title={c.faqTitle} items={c.questions} surface="muted" />
    </LandingPageShell>
  );
}
