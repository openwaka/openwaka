import "./creator.css";
import { ArrowUpRight } from "lucide-react";
import { TaskArt } from "@/components/landing/illustration";
import { LandingClosingCta, LandingFaq, LandingPageShell } from "@/components/landing/landing-primitives";
import { getLandingMessages } from "@/components/landing/messages";
import { localePath } from "@/i18n/metadata";
import { PRIMARY_BUTTON } from "@/components/landing/palette";
import type { Locale } from "@/lib/locale";
import { ShareIdeas } from "./ideas";
import { RewardCalculator } from "./calculator";
import { creditSteps, reachSteps, type CreatorCopy } from "./post";

type Props = { copy: CreatorCopy; locale: Locale; formUrl?: string };

export async function CreatorPage({ copy: c, locale, formUrl }: Props) {
  const { landing } = await getLandingMessages();
  const format = new Intl.NumberFormat(locale).format;
  const withTiers = (text: string) => text.replace("{min}", format(reachSteps.YouTube[0]))
    .replace("{first}", format(creditSteps[0])).replace("{max}", format(creditSteps[creditSteps.length - 1]));
  const questions = c.questions.map(({ q, a }) => ({ q, a: withTiers(a) }));

  return (
    <LandingPageShell path="/creator-program" locale={locale}>
      <section id="top" className="page-width cp-hero" aria-labelledby="cp-headline">
        <div>
          <p className="cp-kicker">{c.program}</p>
          <h1 id="cp-headline">{c.title} <em className="block text-[var(--blue)] [&:lang(zh)]:not-italic">{c.accent}</em></h1>
          <p className="cp-lead">{withTiers(c.promise)}</p>
          {formUrl ? (
            <a className={PRIMARY_BUTTON + " min-h-13 px-7"} href={formUrl} target="_blank" rel="noopener noreferrer" aria-describedby="cp-form-note">
              {c.submit}<ArrowUpRight size={19} aria-hidden />
            </a>
          ) : (
            <button className={PRIMARY_BUTTON + " min-h-13 px-7 disabled:cursor-not-allowed disabled:opacity-55"} type="button" disabled>
              {c.submit}<ArrowUpRight size={19} aria-hidden />
            </button>
          )}
          <p className="cp-form-note" id="cp-form-note">{formUrl ? <>{c.deadline}<span className="sr-only"> {c.formNote}</span></> : c.closed}</p>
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
      <RewardCalculator copy={c.rewards} locale={locale}>
        <ShareIdeas copy={c.ideas} />
      </RewardCalculator>
      <LandingFaq title={c.faqTitle} items={questions} surface="muted" />
      <LandingClosingCta title={landing.cta.title} body={landing.cta.body} start={landing.start}
        openConsole={landing.openConsole} secondary={{ href: localePath("/", locale) + "#channels", label: landing.cta.other }} />
    </LandingPageShell>
  );
}
