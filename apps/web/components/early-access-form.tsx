"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Image from "next/image";
import Link from "next/link";
import { TargetMarketsField } from "./target-markets-field";
import { WakaMark } from "./waka-mark";
import { earlyAccessCopy } from "@/lib/early-access-copy";
import { APPLICATION_CHATS, APPLICATION_KINDS, APPLICATION_ROLES, APPLICATION_SIZES, applicationIdentitySchema, applicationSchema, applicationTools, NO_TOOLS, offeredTools, toggleChoice, TOOL_ICONS } from "@/lib/early-access-form";
import { LOCALE_LABELS, LOCALES, type Locale } from "@/lib/locale";
import { localePrefix } from "@/i18n/routing";
import { publicMail } from "@/lib/public-mail";
import { APPLY_PATH } from "@/lib/early-access-config";
import "./early-access.css";

export function EarlyAccessForm({ locale, source, from, oldAccount }: {
  locale: Locale; source: "direct" | "store" | "agency" | "saas"; from: string; oldAccount: boolean;
}) {
  const c = earlyAccessCopy[locale];
  const [step, setStep] = useState(1);
  const [values, setValues] = useState<Record<string, string | string[]>>({ email: "", company: "", role: "", companySize: "", companyKind: "", chatApps: [], tools: [], targetMarkets: [], firstTask: "" });
  const [errors, setErrors] = useState<string[]>([]);
  const [failed, setFailed] = useState<"failed" | "rateLimited" | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const sourcePage = source === "direct" ? from : source;
  const query = new URLSearchParams({ ...(source !== "direct" ? { source } : {}), ...(from !== "direct" ? { from } : {}) }).toString();
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      try {
        const saved = sessionStorage.getItem("waka-early-access-draft");
        sessionStorage.removeItem("waka-early-access-draft");
        if (!saved) return;
        const draft = JSON.parse(saved);
        if (!draft.values || typeof draft.values !== "object" || ![1, 2].includes(draft.step)) return;
        setValues(previous => Object.fromEntries(Object.entries({ ...previous, roleOther: "", companyKindOther: "", chatAppsOther: "", toolsOther: "" }).map(([key, value]) => {
          const savedValue = draft.values[key];
          const valid = Array.isArray(value)
            ? Array.isArray(savedValue) && savedValue.every((item: unknown) => typeof item === "string")
            : typeof savedValue === "string";
          return [key, !valid ? value : key === "tools" ? offeredTools(savedValue) : savedValue];
        })));
        setStep(draft.step);
      } catch { /* A disabled session store does not prevent applying. */ }
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  useEffect(() => { heading.current?.focus(); }, [step, sent]);
  const prefix = localePrefix(locale);
  const set = (field: string, value: string | string[]) => {
    setValues(previous => ({ ...previous, [field]: value }));
    setErrors(previous => previous.filter(name => name !== field && name !== `${field}Other`));
  };
  const error = (field: string) => errors.includes(field) && <p className="ea-error" id={`${field}-error`}>{c.required}</p>;
  function field(name: string, label: string, placeholder = "", maxLength = 200) {
    return <div className="ea-field"><label htmlFor={name}>{label}</label><input id={name} name={name} type={name === "email" ? "email" : "text"} autoComplete={name === "email" ? "email" : name === "company" ? "organization" : "off"}
      maxLength={maxLength} value={values[name] ?? ""} placeholder={placeholder} aria-invalid={errors.includes(name)} aria-describedby={errors.includes(name) ? `${name}-error` : undefined}
      onChange={event => set(name, event.target.value)} />{error(name)}</div>;
  }
  function toggle(name: string, value: string) {
    const next = toggleChoice(values[name] as string[], value);
    set(name, next);
    if (name === "tools" && !next.includes("other")) set("toolsOther", "");
  }
  function choices(name: string, label: string, options: readonly string[], labels: readonly string[], multiple = false) {
    const selected = values[name];
    return <fieldset className="ea-field" aria-invalid={errors.includes(name)} aria-describedby={errors.includes(name) ? `${name}-error` : undefined}><legend>{label}</legend>{multiple && <p className="ea-hint">{c.multiple}</p>}
      <div className="ea-choices">{options.map((value, index) => <label className="ea-choice" key={value}>
        <input type={multiple ? "checkbox" : "radio"} name={name} value={value} checked={multiple ? selected.includes(value) : selected === value}
          onChange={() => multiple ? toggle(name, value) : set(name, value)} />
        <span>{name === "tools" && TOOL_ICONS[value] && <Image src={`/brands/integrations/${TOOL_ICONS[value]}`} width={18} height={18} alt="" unoptimized />}{value === "other" ? c.other : labels[index]}</span></label>)}</div>{error(name)}
      {(multiple ? selected.includes("other") : selected === "other") && field(`${name}Other`, c.specify)}
    </fieldset>;
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const result = (step === 1 ? applicationIdentitySchema : applicationSchema).safeParse({ ...values, locale, sourcePage });
    const invalid = result.success ? [] : [...new Set(result.error.issues.map(issue => String(issue.path[0])))];
    const first = new Set(["email", "company", "role", "roleOther"]);
    const visible = step === 1 ? invalid.filter(value => first.has(value)) : invalid;
    setErrors(visible); setFailed(null);
    if (visible.length) {
      if (first.has(visible[0])) setStep(1);
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`[name="${visible[0]}"]`)?.focus());
      return;
    }
    if (step === 1) { setStep(2); window.scrollTo(0, 0); return; }
    setBusy(true);
    try {
      const response = await fetch("/api/early-access/apply", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...values, locale, sourcePage }) });
      if (!response.ok) { setFailed(response.status === 429 ? "rateLimited" : "failed"); return; }
      setSent(true); window.scrollTo(0, 0);
    } catch { setFailed("failed"); } finally { setBusy(false); }
  }
  const kind = APPLICATION_KINDS.find(value => value === values.companyKind) ?? "other";
  const role = APPLICATION_ROLES.find(value => value === values.role) ?? "other";
  const tools = applicationTools(kind, role, values.tools as string[]);
  const personal = publicMail.has(String(values.email).split("@")[1]?.toLowerCase());
  return <div className="editorial ea-page" lang={locale}>
    <header className="ea-header"><a className="ea-brand" href={prefix || "/"}><WakaMark />Setall</a><Link href="/login">{c.signIn}</Link></header>
    <main className={`ea-main ${step === 2 && !sent ? "ea-step-two" : ""} ${sent ? "ea-sent" : ""}`}>
      <section className="ea-lead"><Image className="ea-art" src={`/early-access/${sent ? "application-sent" : source}.webp`} width={660} height={400} alt="" priority />
        <h1 ref={sent ? heading : undefined} tabIndex={sent ? -1 : undefined}>{sent ? c.sentTitle : source === "direct" ? c.title : c.ads[source]}{(sent || source === "direct") && <><br /><em>{sent ? c.sentSubtitle : c.offer}</em></>}</h1>
        {sent && <p>{c.sent}</p>}<p>{c.promise}</p>{!sent && <p className="ea-hint">{c.mail}</p>}
        <div className="ea-ticket"><div><strong>{c.amount}</strong><span>{c.creditNote}</span></div><span className="ea-stub"><span>{sent ? c.review : c.approval}</span></span></div>
        {sent && <button className="ea-link" onClick={() => { setSent(false); setStep(1); }}>{c.change}</button>}
      </section>
      {!sent && <form className="ea-card" noValidate onSubmit={submit}>
        <div className="ea-card-heading"><h2 ref={heading} tabIndex={-1}>{step === 1 ? c.aboutYou : c.aboutTeam}</h2><span>{c.step} {step} {c.of} 2</span></div>
        {oldAccount && <p className="ea-notice">{c.old} <Link href="/chat">Setall →</Link></p>}
        {step === 1 ? <>
          {field("email", c.email, "you@company.com", 254)}{personal && <p className="ea-hint">{c.personal}</p>}
          {field("company", c.company, c.companyPlaceholder)}
          {choices("role", c.role, APPLICATION_ROLES, c.roles)}
        </> : <>
          {choices("companySize", c.companySize, APPLICATION_SIZES, c.sizes)}
          {choices("companyKind", c.companyKind, APPLICATION_KINDS, c.kinds)}
          {choices("chatApps", c.chatApps, APPLICATION_CHATS, APPLICATION_CHATS, true)}
          {choices("tools", c.tools, tools, tools.map(value => value === NO_TOOLS ? c.noTools : value), true)}
          <TargetMarketsField locale={locale} value={values.targetMarkets as string[]} onChange={value => set("targetMarkets", value)} />
          <div className="ea-field"><label htmlFor="firstTask">{c.firstTask}</label><textarea id="firstTask" name="firstTask" maxLength={1000} value={values.firstTask} placeholder={c.taskPlaceholder} aria-invalid={errors.includes("firstTask")} aria-describedby={errors.includes("firstTask") ? "firstTask-error" : undefined} onChange={event => set("firstTask", event.target.value)} />{error("firstTask")}</div>
        </>}
        {errors.length > 0 && <p role="alert" className="ea-error">{c.missing}</p>}{failed && <p role="alert" className="ea-error">{c[failed]}</p>}
        <div className="ea-actions">{step === 2 && <button type="button" className="ea-back" disabled={busy} onClick={() => { setStep(1); setErrors([]); }}>{c.back}</button>}
          <button className="ea-primary" disabled={busy}>{busy ? c.sending : step === 1 ? c.continue : c.send}</button></div>
        <p className="ea-hint">{c.existing}</p><p className="ea-terms">{c.termsLead} <a href={`${prefix}/terms`}>{c.terms}</a> {c.and} <a href={`${prefix}/privacy`}>{c.privacy}</a>.</p>
      </form>}
    </main>
    <footer className="ea-languages">{LOCALES.map(language => <a key={language} href={`${localePrefix(language)}${APPLY_PATH}${query ? `?${query}` : ""}`} aria-current={locale === language ? "page" : undefined}
      onClick={() => { try { if (!sent) sessionStorage.setItem("waka-early-access-draft", JSON.stringify({ values, step })); } catch { /* Optional draft preservation. */ } }}>{LOCALE_LABELS[language]}</a>)}</footer>
  </div>;
}
