import { ArrowUpRight, ChevronDown, Globe2, Plus, Sparkle } from "lucide-react";
import { WakaMark } from "@/components/waka-mark";
import { LOCALE_LABELS, LOCALE_MENU_LABELS, LOCALES, type Locale } from "@/lib/locale";
import type { CreatorCopy } from "./post";
import { CreatorActions, LanguageMenu } from "./interactions";
import { CreatorSelection, RewardCalculator } from "./calculator";
import { creditSteps, platforms, reachSteps } from "./post";
import { SocialIcon } from "./social";

type Props = {
  copy: CreatorCopy;
  locale: Locale;
  routes: Record<Locale, string>;
  home: string;
  start: string;
  support: string;
  demo: boolean;
};

export function CreatorPage({ copy: c, locale, routes, home, start, support, demo }: Props) {
  const links = [c.how, c.rewards.nav, c.rewards.requiredNav, c.faq];
  const format = new Intl.NumberFormat(locale).format;
  const promise = c.promise.replace("{min}", format(reachSteps.YouTube[0]))
    .replace("{first}", format(creditSteps[0])).replace("{max}", format(creditSteps[creditSteps.length - 1]));
  const brand = <a className="cp-brand" href={home}><WakaMark width={34} height={34} aria-hidden="true" />Waka</a>;

  return (
    <div className="editorial cp">
      <header className="cp-top">
        <div className="cp-width">
          {brand}
          <nav aria-label={c.program}>
            {["steps", "rewards", "requirements", "faq"].map((id, i) => <a key={id} href={"#" + id}>{links[i]}</a>)}
          </nav>
          <div className="cp-tools">
            <LanguageMenu label={LOCALE_MENU_LABELS[locale]} routes={routes} locale={locale}>
              <Globe2 size={17} aria-hidden /><span>{locale.split("-")[0].toUpperCase()}</span><ChevronDown size={14} aria-hidden />
            </LanguageMenu>
            <a href={start} className="cp-btn cp-dark">{c.open}<ArrowUpRight size={16} aria-hidden /></a>
          </div>
        </div>
      </header>
      <main>
        <CreatorSelection>
          <section className="cp-hero" aria-labelledby="cp-headline">
            <div className="cp-scene" aria-hidden="true"><div /><div /></div>
            <div className="cp-intro">
              <p className="cp-kicker"><Sparkle size={15} fill="currentColor" aria-hidden />{c.program}<Sparkle size={15} fill="currentColor" aria-hidden /></p>
              <h1 id="cp-headline">{c.title}<br /><em>{c.accent}</em></h1>
              <p className="cp-sub">{c.description} {promise}</p>
              <a className="cp-estimate-link" href="#rewards">{demo ? c.rewards.preview : c.rewards.title} <ChevronDown size={14} aria-hidden /></a>
              <CreatorActions copy={c.actions} demo={demo} returnTo={routes[locale]} locale={locale} rewards={c.rewards} />
              <div className="cp-networks" role="group" aria-label={c.platforms}>
                {platforms.map(name => <a href={"#rewards-" + name} key={name} title={name + " · " + c.rewards.nav} aria-label={name + " · " + c.rewards.nav}>
                  <SocialIcon name={name} />
                </a>)}
              </div>
            </div>
          </section>
          <section id="steps" className="cp-reading cp-steps">
            <h2>{c.how}</h2>
            <ol>{c.steps.map(({ title, body }, i) => <li key={title}>
              <span aria-hidden="true">0{i+1}</span>
              <h3>{title}</h3>
              <p>{body}</p>
            </li>)}</ol>
          </section>
          <RewardCalculator copy={c.rewards} locale={locale} preview={demo} submitLabel={c.actions.submit} />
          <section id="faq" className="cp-reading cp-faq">
            <div><h2>{c.faqTitle}</h2><a href={support}>{c.help} <ArrowUpRight size={16} aria-hidden /></a></div>
            {c.groups.map(group => <div key={group.title} className="cp-group">
              <h3>{group.title}</h3>
              <div>{group.questions.map(({ q, a }) => <details name="creator-faq" key={q}>
                <summary>{q}<Plus size={19} aria-hidden /></summary><p>{a}</p>
              </details>)}</div>
            </div>)}
          </section>
        </CreatorSelection>
      </main>
      <footer className="cp-width cp-end">{brand}
        <nav aria-label={LOCALE_MENU_LABELS[locale]}>
          {LOCALES.map(l => <a key={l} lang={l} href={routes[l]} aria-current={l === locale ? "page" : undefined}>{LOCALE_LABELS[l]}</a>)}
        </nav>
      </footer>
    </div>
  );
}
