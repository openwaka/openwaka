"use client";

import { useEffect, useState } from "react";
import { ArrowRight, Check } from "lucide-react";
import type { Locale } from "@/lib/locale";
import { OPENWAKA_PROFILE_URLS } from "@/lib/social-profiles";
import { TOP_UP_PACKS } from "../pricing-copy";
import { creditSteps, estimate, normalizeReach, platforms, reachSteps, type CreatorCopy, type Platform } from "./post";
import { SocialIcon } from "./social";

type Props = { copy: CreatorCopy["rewards"]; locale: Locale; children: React.ReactNode };

export function RewardCalculator({ copy: c, locale, children }: Props) {
  const [platform, choose] = useState<Platform>("LinkedIn");
  const [count, setCount] = useState("");
  useEffect(() => {
    function selectFromLink() {
      const selected = platforms.find(name => location.hash === "#rewards-" + name);
      if (selected) {
        choose(selected);
        document.getElementById("rewards")?.scrollIntoView({ block: "start" });
      }
    }
    selectFromLink();
    window.addEventListener("hashchange", selectFromLink);
    return () => window.removeEventListener("hashchange", selectFromLink);
  }, []);
  const result = estimate(platform, count);
  const format = new Intl.NumberFormat(locale).format;
  const dollars = new Intl.NumberFormat(locale, {
    style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", minimumFractionDigits: 0, maximumFractionDigits: 2,
  }).format;
  const worth = (credits: number) => dollars(credits * TOP_UP_PACKS[0].priceUsd / TOP_UP_PACKS[0].credits);
  const metric = platform === "LinkedIn" ? c.impressions : c.views;
  const next = (result?.index ?? -1) + 1;
  const tiers = reachSteps[platform];
  const guide = c.byPlatform[platform];
  const profile = platform === "Instagram" ? undefined : OPENWAKA_PROFILE_URLS[platform];

  return (
    <section id="rewards" className="page-width cp-rewards" aria-labelledby="cp-reward-title">
      <h2 id="cp-reward-title">{c.title}</h2>
      <p className="cp-lede">{c.intro.replace("{metric}", locale === "de" ? metric : metric.toLocaleLowerCase(locale))}</p>
      <div className="cp-tabs" role="group" aria-label={c.nav}>
        {platforms.map(name => (
          <button key={name} id={"rewards-" + name} type="button" aria-pressed={platform === name}
            onClick={() => {
              choose(name);
              history.replaceState(history.state, "", "#rewards-" + name);
            }} aria-controls="cp-amounts requirements" aria-label={name}>
            <SocialIcon name={name} /><span>{name}</span>
          </button>
        ))}
      </div>
      <div className="cp-breakdown">
        <div>
          <table id="cp-amounts">
            <caption className="sr-only">{platform} · {c.nav}</caption>
            <thead><tr><th scope="col">{metric}</th><th scope="col">{c.credits}</th><th scope="col">{c.worth} (USD)</th></tr></thead>
            <tbody>{tiers.map((n, i) => (
              <tr key={n} aria-current={result?.index === i ? "true" : undefined}>
                <th scope="row"><button type="button" onClick={() => setCount(String(n))}>
                  {format(n)}{tiers[i + 1] ? "–" + format(tiers[i + 1] - 1) : "+"}
                </button></th>
                <td>{format(creditSteps[i])}</td>
                <td>{worth(creditSteps[i])}</td>
              </tr>
            ))}</tbody>
          </table>
          <p className="cp-fine">{c.priceNote}</p>
        </div>
        <div className="cp-estimator">
          <h3>{c.calc}</h3>
          <label htmlFor="cp-count">{platform} · {metric}</label>
          <input id="cp-count" placeholder={format(10000)} inputMode="numeric" aria-describedby="cp-result" maxLength={20}
            value={count} aria-invalid={!!count && !result} onChange={e => setCount(normalizeReach(e.target.value, locale))} />
          <div className="cp-value">{c.estimate}
            <output htmlFor="cp-count" aria-live="polite">{result ? format(result.credits) : "—"}
              {result && <small>{worth(result.credits)}</small>}
            </output>
          </div>
          <p id="cp-result" role="status">{!count ? c.tip : !result ? c.invalid : !result.credits ? c.low : result.remaining
            ? c.next.replace("{reach}", format(tiers[next])).replace("{credits}", format(creditSteps[next]))
            : c.max}</p>
        </div>
      </div>
      {children}
      <div id="requirements" className="cp-requirements">
        <h2 id="cp-requirements-title">{c.required}</h2>
        <div className="cp-guidelines">
          <div className="cp-guide" aria-live="polite" aria-atomic="true">
            <a href="#rewards"><SocialIcon name={platform} />{platform}<ArrowRight aria-hidden size={16} className="-rotate-90" /></a>
            <p>
              <strong>{c.postLabel}</strong>
              {guide.post.split(/(@openwaka|#openwaka)/).map((part, index) => {
                if (part === "@openwaka" && profile) {
                  return <a key={index} href={profile} target="_blank" rel="noopener noreferrer">{part}</a>;
                }
                return part === "#openwaka" ? <b key={index}>{part}</b> : part;
              })}
            </p>
            <p><strong>{c.proofLabel}</strong>{guide.proof}</p>
          </div>
          <ul>{c.checks.map(item => <li key={item}><Check size={18} strokeWidth={2.3} aria-hidden />{item}</li>)}</ul>
        </div>
      </div>
    </section>
  );
}
