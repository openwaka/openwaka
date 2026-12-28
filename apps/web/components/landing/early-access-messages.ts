import { MICROS_PER_USD, readCreditUsd } from "@waka/db/credits";
import { EARLY_ACCESS_COPY } from "@/components/landing/early-access-copy";
import { wholeCredits } from "@/lib/credits";
import { applicationRequired } from "@/lib/early-access-config";
import { localeTag, type Locale } from "@/lib/locale";
import type en from "@/messages/en.json";

/** Build-time copy selection, including the same FAQ answers used for structured data. Never mutate the base messages. */
export function earlyAccessMessages(messages: typeof en, locale: Locale, env: NodeJS.ProcessEnv = process.env): typeof en {
  if (!applicationRequired(env)) return messages;
  const m = structuredClone(messages);
  const c = EARLY_ACCESS_COPY[locale];
  const reward = { q: c.rewardQuestion, a: c.rewardAnswer };
  m.Landing.start = c.apply;
  m.Landing.steps.title = c.stepsTitle;
  m.Landing.steps.items = [
    { title: c.short, body: c.applyBody },
    { title: c.approvedTitle, body: c.approvedBody },
    { title: c.taskTitle, body: c.taskBody },
  ];
  m.Landing.faq.items[0].a = c.startAnswer;
  m.Landing.faq.items.push(reward);
  m.Landing.cta.title = c.closingTitle;
  m.Landing.cta.body = c.closingBody;
  m.Product.shared.steps.items[0] = { h: c.apply, b: c.startAnswer };
  m.Product.shared.cta.body = c.closingBody;
  m.Product.overview.faq[5].a = c.rewardAnswer;
  m.Product.overview.faq.push(reward);
  m.Pricing.hero.body = c.pricingBody;
  const free = m.Pricing.plans.free;
  free.name = c.planName;
  free.subtitle = c.planSubtitle;
  free.price = c.amount;
  free.cadence = c.creditCount.replace("{credits}", new Intl.NumberFormat(localeTag(locale)).format(wholeCredits(BigInt(200) * MICROS_PER_USD, readCreditUsd(env))));
  free.ctaStart = c.apply;
  free.features[0] = c.neverExpire;
  m.Pricing.plans.team.subtitle = c.teamSubtitle;
  m.Pricing.plans.selfHosted.subtitle = c.selfHosted;
  m.Pricing.faq.items[2].a = c.members;
  m.Pricing.faq.items.push(reward);
  m.Pricing.cta.title = c.closingTitle;
  m.Pricing.cta.body = c.closingBody;
  m.Meta.pricing.description = c.pricingBody;
  m.Slack.steps[0].body = c.slackFirst;
  m.Slack.steps[2].body = c.slackLast;
  return m;
}
