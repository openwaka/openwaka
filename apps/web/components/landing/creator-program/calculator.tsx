"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ArrowRight, Check, ChevronDown, Info } from "lucide-react";
import type { Locale } from "@/lib/locale";
import { TOP_UP_PACKS } from "../pricing-copy";
import { creditSteps, estimate, normalizeReach, platforms, reachSteps, type CreatorCopy, type Platform } from "./post";
import { SocialIcon } from "./social";

const Selection = createContext<{
  platform: Platform;
  choose: (platform: Platform) => void;
  submit: RefObject<HTMLButtonElement | null>;
} | null>(null);

export function useCreatorSelection() {
  const value = useContext(Selection);
  if (!value) throw new Error("Missing creator selection");
  return value;
}

export function CreatorSelection({ children }: { children: ReactNode }) {
  const [platform, choose] = useState<Platform>("LinkedIn");
  const submit = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    function selectFromLink() {
      const selected = platforms.find(name => location.hash === "#rewards-" + name);
      if (selected && !document.querySelector(".cp-dialog[open]")) {
        choose(selected);
        document.getElementById("rewards")?.scrollIntoView?.({ block: "start" });
      }
    }
    selectFromLink();
    window.addEventListener("hashchange", selectFromLink);
    return () => window.removeEventListener("hashchange", selectFromLink);
  }, []);
  return <Selection.Provider value={{ platform, choose, submit }}>{children}</Selection.Provider>;
}

export function RewardCalculator({ copy: c, locale, preview, submitLabel }: {
  copy: CreatorCopy["rewards"]; locale: Locale; preview: boolean; submitLabel: string;
}) {
  const { platform, choose, submit } = useCreatorSelection();
  const [count, setCount] = useState("");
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
  return <section id="rewards" className="cp-rewards cp-reading" aria-labelledby="cp-reward-title">
    <p className="cp-overline">{preview ? c.preview : c.nav}</p>
    <h2 id="cp-reward-title">{c.title}</h2>
    <p className="cp-lede">{c.intro.replace("{metric}", metric.toLocaleLowerCase(locale))}</p>
    <div className="cp-tabs" role="group" aria-label={c.nav}>
      {platforms.map(name => <button key={name} id={"rewards-" + name} type="button" aria-pressed={platform === name}
        onClick={() => {
          choose(name);
          if (location.hash !== "#rewards-" + name) {
            try { history.replaceState(history.state, "", "#rewards-" + name); }
            catch { location.hash = "rewards-" + name; }
          }
        }} aria-controls="cp-amounts requirements" aria-label={name}>
        <SocialIcon name={name} /><span>{name}</span>
      </button>)}
    </div>
    <table id="cp-amounts">
      <caption className="cp-sr">{platform} · {c.nav}</caption>
      <thead><tr><th scope="col">{metric}</th><th scope="col">{c.credits}</th><th scope="col">{c.worth} <span>USD</span></th></tr></thead>
      <tbody>{tiers.map((n, i) => <tr key={n} aria-current={result?.index === i ? "true" : undefined}>
        <th scope="row"><button type="button" onClick={() => setCount(String(n))}>
          {format(n)}{tiers[i + 1] ? "–" + format(tiers[i + 1] - 1) : "+"}
        </button></th>
        <td>{format(creditSteps[i])}</td>
        <td>{worth(creditSteps[i])}</td>
      </tr>)}</tbody>
    </table>
    <p className="cp-fine">{c.priceNote}</p>
    <div className="cp-estimator">
      <div className="cp-stat">
        <label>{c.calc}<input placeholder={metric} inputMode="numeric" aria-describedby="cp-result" maxLength={20}
          value={count} aria-invalid={!!count && !result} onChange={e => setCount(normalizeReach(e.target.value, locale))} /></label>
        <ArrowRight size={21} aria-hidden />
        <div>{c.estimate}<output aria-live="polite">{result ? format(result.credits) : "—"}
          {result && <small>{worth(result.credits)}</small>}</output></div>
      </div>
      <p id="cp-result" role="status">{!count ? c.tip : !result ? c.invalid : !result.credits ? c.low : result.remaining
        ? c.next.replace("{reach}", format(tiers[next])).replace("{credits}", format(creditSteps[next]))
        : c.max}</p>
    </div>
    <div id="requirements" className="cp-requirements">
      <h2>{c.required}</h2>
      <a className="cp-current" href="#rewards"><SocialIcon name={platform} />{platform}<ChevronDown aria-hidden size={15} /></a>
      <div className="cp-guide" aria-live="polite" aria-atomic="true">
        <p><strong>{c.postLabel}</strong><span>{guide.post}</span></p>
        <p><strong>{c.proofLabel}</strong><span>{guide.proof}</span></p>
      </div>
      <ul>{c.checks.map(item => <li key={item}><Check size={17} strokeWidth={2.6} aria-hidden />{item}</li>)}</ul>
      <div className="cp-submit-row">
        <button className="cp-btn cp-primary" type="button" onClick={() => submit.current?.click()}>
          {submitLabel}<ArrowRight size={16} aria-hidden />
        </button>
        <p><Info size={16} aria-hidden />{c.rules}</p>
      </div>
    </div>
  </section>;
}
