"use client";

import { useState } from "react";
import { RotateCcw } from "lucide-react";
import { COMMISSION_MONTHS, RATE_PERCENT, TOP_UP_STEP, commissionEstimate } from "./commission";
import { DEFAULT_TEAM_TIER_ID, TEAM_TIERS } from "./pricing-copy";
import type en from "@/messages/en.json";
import type { Locale } from "@/lib/locale";

type Copy = typeof en.Experts;

const PANEL = "min-w-0 p-[clamp(24px,3.3vw,56px)] max-[760px]:p-5";
const FIELD = "grid grid-cols-[1fr_120px] items-center gap-2.5 font-[550] max-[760px]:grid-cols-[1fr_104px] max-[760px]:text-[15px]";
const INPUT = "min-h-[46px] w-full min-w-0 rounded-[10px] border border-[#c9c3b6] bg-white px-3 py-2.5 text-base font-medium aria-invalid:border-[#b42318]";
const ROW = "flex items-baseline justify-between gap-3 border-t border-[var(--rule)] py-3.5";

export function CommissionCalculator({ copy, locale }: { copy: Copy["calc"]; locale: Locale }) {
  const [clients, setClients] = useState("1");
  const [months, setMonths] = useState(COMMISSION_MONTHS);
  const [plan, setPlan] = useState(DEFAULT_TEAM_TIER_ID);
  const [topUp, setTopUp] = useState(String(TOP_UP_STEP));
  const tier = TEAM_TIERS.find((item) => item.id === plan)!;
  const extra = Number(topUp);
  const validTopUp = /^\d+$/.test(topUp) && Number.isSafeInteger(extra) && extra % TOP_UP_STEP === 0;
  const validClients = /^[1-9]\d{0,3}$/.test(clients);
  const valid = validClients && validTopUp;
  const estimate = valid ? commissionEstimate(Number(clients), tier.priceUsd, extra, months) : null;
  const money = new Intl.NumberFormat(locale, { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  const usd = (amount?: number) => amount === undefined ? "—" : money.format(amount);
  const threshold = estimate?.firstThreshold ? copy.month.replace("{n}", String(estimate.firstThreshold)) : copy.carry;

  function reset() {
    setClients("1");
    setMonths(COMMISSION_MONTHS);
    setPlan(DEFAULT_TEAM_TIER_ID);
    setTopUp(String(TOP_UP_STEP));
  }

  return (
    <div className="grid grid-cols-2 rounded-3xl border border-[var(--rule)] bg-[#fffefa] tabular-nums max-[940px]:grid-cols-1 max-[760px]:rounded-2xl">
      <div className={PANEL + " grid gap-5"}>
        <label className={FIELD}>{copy.clients}
          <input id="partner-clients" type="number" min="1" max="9999" step="1" inputMode="numeric" required value={clients} className={INPUT}
            aria-invalid={!validClients} aria-describedby={validClients ? undefined : "clients-error"} onChange={(e) => setClients(e.target.value)} />
          {!validClients && <span role="alert" className="col-span-full text-sm text-destructive" id="clients-error">{copy.invalid}</span>}
        </label>
        <label className={FIELD}>{copy.plan}
          <select id="partner-plan" value={plan} onChange={(e) => setPlan(e.target.value as typeof plan)} className={INPUT + " max-[760px]:px-1.5"}>
            {TEAM_TIERS.map((item) => <option key={item.id} value={item.id}>{money.format(item.priceUsd)}</option>)}
          </select>
        </label>
        <div>
          <label htmlFor="partner-topups" className={FIELD}>
            {copy.topups}
            <input id="partner-topups" type="number" min={0} step={TOP_UP_STEP} inputMode="numeric" required value={topUp} className={INPUT}
              aria-invalid={!validTopUp} aria-describedby={validTopUp ? "topups-hint" : "topups-hint topups-error"}
              onChange={(e) => setTopUp(e.target.value)} />
          </label>
          <p id="topups-hint" className="mt-1 text-sm text-[#605e57]">{copy.topUpHint}</p>
          {!validTopUp && <p role="alert" className="text-sm text-destructive" id="topups-error">
            {copy.invalidTopUp.replace("{step}", money.format(TOP_UP_STEP))}
          </p>}
        </div>
        <label className={FIELD}>
          <span>{copy.months}</span><strong className="justify-self-end text-[var(--blue)]">{months}</strong>
          <input id="partner-months" type="range" min={1} max={COMMISSION_MONTHS} value={months}
            className="col-span-full h-7 w-full cursor-pointer accent-[var(--blue)]" onChange={(e) => setMonths(e.target.valueAsNumber)} />
        </label>
        <button type="button" onClick={reset}
          className="inline-flex items-center gap-1.5 justify-self-start text-[15px] font-[650] text-[var(--blue)] hover:underline">
          <RotateCcw aria-hidden size={15} />{copy.reset}
        </button>
      </div>
      <div id="commission-estimate" aria-live="polite" aria-atomic="true"
        className={PANEL + " flex flex-col justify-center border-l border-[var(--rule)] wrap-anywhere max-[940px]:border-t max-[940px]:border-l-0"}>
        <p className="font-semibold">{copy.total}</p>
        <output htmlFor="partner-clients partner-plan partner-topups partner-months"
          className="my-2 block text-[length:clamp(52px,5.45vw,88px)] leading-[1.16] font-normal tracking-[-.025em] text-[var(--blue)] [font-family:var(--display)] max-[760px]:text-[length:clamp(38px,10vw,64px)]">
          {usd(estimate?.total)}
        </output>
        {estimate && <p className="text-sm">{usd(estimate.eligible)} × {RATE_PERCENT}% × {months}</p>}
        <dl className="mt-[30px] max-[760px]:text-[15px]">
          <div className={ROW}><dt>{copy.eligible}</dt><dd className="text-right font-[650]">{usd(estimate?.eligible)}</dd></div>
          <div className={ROW}><dt>{copy.monthly} · {RATE_PERCENT}%</dt><dd className="text-right font-[650]">{usd(estimate?.monthly)}</dd></div>
          <div className={ROW}><dt>{copy.threshold}</dt><dd className="text-right font-[650]">{valid ? threshold : "—"}</dd></div>
        </dl>
      </div>
    </div>
  );
}
