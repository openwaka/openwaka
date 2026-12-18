"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Check, Copy, Info, Lightbulb, Link2, Sparkles, Upload, PenLine, X } from "lucide-react";
import { LOCALES, LOCALE_LABELS, type Locale } from "@/lib/locale";
import { rememberLocale } from "@/lib/locale-preference";
import {
  creatorWindow, creditSteps, eligibleDay, estimate, normalizeReach, platforms, postHandle, postIdentity, postPlatform,
  evidenceFor, proofLimit, recordingLimit, validRecordingLink, reachSteps, submissionHandle, type CreatorAccount, type CreatorCopy, type Platform,
} from "./post";
import { creatorPrompts, startCreatorDraft } from "@/lib/creator-draft";
import { WakaMark } from "@/components/waka-mark";
import { loginHref } from "@/lib/auth/post-auth-destination";
import { useCreatorSelection } from "./calculator";
import { SocialIcon } from "./social";

type Actions = CreatorCopy["actions"];

export function LanguageMenu({ label, locale, routes, children }: {
  label: string; locale: Locale; routes: Record<Locale, string>; children: ReactNode;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: PointerEvent) => {
      if (menu.current && !menu.current.contains(e.target as Node)) menu.current.open = false;
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);
  return <details ref={menu} className="cp-language" onKeyDown={e => {
    if (e.key === "Escape") {
      e.currentTarget.open = false;
      e.currentTarget.querySelector("summary")?.focus();
    }
  }} onBlur={e => {
    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
  }}>
    <summary aria-label={label}>{children}</summary>
    <div>{LOCALES.map(l => <a key={l} href={routes[l]} lang={l} onClick={() => rememberLocale(l)} aria-current={l === locale ? "page" : undefined}>
      {LOCALE_LABELS[l]}{l === locale && <Check size={15} aria-hidden />}
    </a>)}</div>
  </details>;
}

type ReviewProps = { rewards: CreatorCopy["rewards"]; locale: Locale; demo: boolean; returnTo: string };

/** Isolated example for the offline preview. It never accesses member history, the chat service or submission API. */
function DraftPreview({ c, locale, rewards }: { c: Actions; locale: Locale; rewards: CreatorCopy["rewards"] }) {
  const selection = useCreatorSelection();
  const [platform, setPlatform] = useState<Platform>(selection.platform);
  const [work, setWork] = useState("");
  const [allowed, setAllowed] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [feedback, setFeedback] = useState("");
  const editor = useRef<HTMLTextAreaElement>(null);
  const editing = draft !== null;
  useEffect(() => {
    if (editing) editor.current?.focus();
  }, [editing]);
  return <div className="cp-conversation">
    <div className="cp-sample-banner"><strong>{c.sampleBadge}</strong>{c.draftDemo}</div>
    <p className="cp-sent">{creatorPrompts[locale]}</p>
    <div className="cp-reply"><WakaMark width={29} height={29} aria-hidden /><div>
      {draft === null ? <>
        <label>{c.work}<textarea rows={3} value={work} onChange={e => {
          setWork(e.target.value);
          setAllowed(false);
        }} /></label>
        <p>{c.pickPlatform}</p>
        <div className="cp-platforms" role="group" aria-label={c.network}>
          {platforms.map(name => <button key={name} aria-pressed={name === platform} aria-label={name} title={name}
            onClick={() => setPlatform(name)}><SocialIcon name={name} /></button>)}
        </div>
        <label className="cp-check"><input type="checkbox" checked={allowed} onChange={e => setAllowed(e.target.checked)} />{c.allow}</label>
        <button className="cp-btn cp-primary" disabled={!allowed || !work.trim()} onClick={() => {
          const sep = platform === "X" ? " " : "\n\n";
          const tag = work.toLowerCase().includes("openwaka") ? "" : sep + (platform === "X" ? "@openwaka" : "OpenWaka");
          const ad = ["LinkedIn", "Instagram", "TikTok"].includes(platform) && !/#ad\b/i.test(work) ? " #ad" : "";
          setDraft(c.disclosure + (platform === "LinkedIn" ? "" : ad) + sep + work.trim() + tag + (platform === "LinkedIn" ? ad : ""));
        }}>{c.write}</button>
      </> : <>
        <strong>{platform}</strong>
        <textarea aria-label={c.write} ref={editor} value={draft} rows={6} onChange={e => { setDraft(e.target.value); setFeedback(""); }} />
        <p className="cp-hint">{rewards.byPlatform[platform].post}</p>
        <p className="cp-hint">{c.sampleNote}</p>
        <div className="cp-buttons">
          <button className="cp-back" onClick={() => { setDraft(null); setFeedback(""); }}>{c.back}</button>
          <button className="cp-btn cp-primary" disabled={!draft.trim()} onClick={async () => {
            try {
              await navigator.clipboard.writeText(draft);
              setFeedback(c.copied);
            } catch {
              editor.current?.select();
              setFeedback(c.manualCopy);
            }
          }}><Copy size={16} aria-hidden />{feedback || c.copyDraft}</button>
        </div>
      </>}
    </div></div>
  </div>;
}

type AccountState = CreatorAccount | "loading" | "login" | "error";

function Submit({ c, demo, returnTo, ...props }: ReviewProps & { c: Actions; onDraft: () => void; onClose: () => void }) {
  const { platform } = useCreatorSelection();
  const [account, setAccount] = useState<AccountState>(() => demo ? {
    userId: "demo", email: "alex@example.com",
    workspaces: [{ id: "demo-1", name: "Default" }, { id: "demo-2", name: "Studio Azul" }],
  } : "loading");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (demo) return;
    const controller = new AbortController();
    fetch("/api/creator-program", { credentials: "same-origin", cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (response.status === 401) return "login" as const;
        if (!response.ok) return "error" as const;
        return await response.json() as CreatorAccount;
      })
      .then(result => { if (!controller.signal.aborted) setAccount(result); })
      .catch(() => { if (!controller.signal.aborted) setAccount("error"); });
    return () => controller.abort();
  }, [demo, attempt]);
  if (account === "loading") return <p role="status">{c.loading}</p>;
  if (account === "login") return <>
    <p>{c.loginInfo}</p>
    <a className="cp-btn cp-primary cp-full" href={loginHref(returnTo + "?action=submit&platform=" + platform)}>{c.login}<ArrowRight size={17} aria-hidden /></a>
  </>;
  if (account === "error") return <>
    <p role="alert">{c.loadError}</p>
    <button className="cp-btn cp-primary cp-full" onClick={() => { setAccount("loading"); setAttempt(attempt + 1); }}>{c.retry}</button>
  </>;
  if (!account.workspaces.length) return <>
    <p>{c.noTeam}</p><form method="get" action="/onboarding/org"><button className="cp-btn cp-primary cp-full">{c.setup}</button></form>
  </>;
  return <SubmissionForm {...props} demo={demo} account={account} c={c} />;
}

type SubmissionProps = Omit<ReviewProps, "returnTo"> & {
  c: Actions; account: CreatorAccount; onDraft: () => void; onClose: () => void;
};

function SubmissionForm({ c, rewards, locale, demo, account, onDraft, onClose }: SubmissionProps) {
  const { platform, choose: setPlatform } = useCreatorSelection();
  const [answers, setAnswers] = useState<Array<boolean | null>>([null, null, null]);
  const [details, setDetails] = useState(false);
  const [workspace, setWorkspace] = useState(account.workspaces.length === 1 ? account.workspaces[0].id : "");
  const [url, setUrl] = useState("");
  const [accountName, setAccountName] = useState("");
  const [day, setDay] = useState("");
  const [count, setCount] = useState("");
  const [owner, setOwner] = useState(false);
  const [older, setOlder] = useState(false);
  const [ads, setAds] = useState(false);
  const [proof, setProof] = useState<File>();
  const [recording, setRecording] = useState("");
  const [sampleProof, setSampleProof] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState("");
  const [today] = useState(() => new Date());
  const bodyPane = useRef<HTMLDivElement>(null);
  const proofField = useRef<HTMLInputElement>(null);
  const offset = today.getTimezoneOffset();
  const range = creatorWindow(today.getTime(), offset);
  const team = account.workspaces.find(item => item.id === workspace);
  const post = postIdentity(url);
  const validUrl = post?.platform === platform;
  const name = submissionHandle(accountName, url);
  const metric = platform === "LinkedIn" ? c.metricImpressions : c.metricViews;
  const tag = rewards.byPlatform[platform].post;
  const result = estimate(platform, count);
  const format = new Intl.NumberFormat(locale).format;
  const tier = (result?.index ?? -1) + 1;
  const dateValid = eligibleDay(day, today.getTime(), offset);
  const eligible = answers.every(Boolean);
  const evidence = evidenceFor(platform, Number(count));
  const video = evidence === "recording";
  const example = demo && sampleProof;
  const badProof = proof && (!proof.size || (video
    ? proof.type !== "video/mp4" || proof.size > recordingLimit
    : !["image/png", "image/jpeg"].includes(proof.type) || proof.size > proofLimit));
  const canUseLink = video && !proof && !example;
  const hasProof = example || (proof ? !badProof : evidence === "optional" || (video && validRecordingLink(recording)));
  const ready = !!(details && eligible && validUrl && name && dateValid && result?.credits && team && owner && older && hasProof);
  const firstDay = new Intl.DateTimeFormat(locale, {
    month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
  }).format(new Date(range.first));
  const questions = [
    [c.reach.replace("{metric}", metric), c.source, c.later],
    [c.tagged, tag, c.fix],
    [c.recent.replace("{date}", firstDay), c.window, c.expired],
  ];
  const teamLabel = (item: CreatorAccount["workspaces"][number]) =>
    account.workspaces.some(w => w.id !== item.id && w.name === item.name) ? item.name + " · " + item.id.slice(-8) : item.name;
  useEffect(() => {
    if (bodyPane.current) {
      bodyPane.current.scrollTop = 0;
      bodyPane.current.focus({ preventScroll: true });
    }
  }, [details, receipt]);
  function clearProof() {
    setProof(undefined); setRecording(""); setSampleProof(false);
    if (proofField.current) proofField.current.value = "";
  }
  function resetEvidence() {
    setCount(""); clearProof(); setDay(""); setOwner(false); setOlder(false); setAds(false); setError("");
  }
  function changePlatform(next: Platform) {
    if (platform === next) return;
    setPlatform(next);
    if (location.hash.startsWith("#rewards-")) {
      try { history.replaceState(history.state, "", "#rewards-" + next); }
      catch { /* Local preview may not permit rewriting the URL. */ }
    }
    setAnswers([null, null, null]);
    setDetails(false);
    setUrl(""); setAccountName("");
    resetEvidence();
  }
  function sample() {
    resetEvidence();
    setUrl({
      LinkedIn: "https://www.linkedin.com/posts/creator-demo-activity-1234567890123456789",
      X: "https://x.com/creator_demo/status/1234567890123456789",
      Instagram: "https://www.instagram.com/reel/DEMOexample/",
      YouTube: "https://www.youtube.com/watch?v=DEMOexample",
      TikTok: "https://www.tiktok.com/@creator_demo/video/1234567890123456789",
    }[platform]);
    setAccountName("creator_demo"); setDay(range.today); setCount("10000");
    setSampleProof(evidenceFor(platform, 10000) !== "optional");
  }
  const chips = <div className="cp-chips" role="group" aria-label={c.where}>
    {platforms.map(p => <button type="button" key={p} aria-pressed={platform === p} disabled={pending}
      onClick={() => changePlatform(p)}><SocialIcon name={p} />{p}</button>)}
  </div>;
  async function submit() {
    if (!ready || pending || !post || !name) return;
    if (demo) { setReceipt("DEMO-001"); return; }
    setPending(true);
    setError("");
    try {
      const body = new FormData();
      body.set("expectedUser", account.userId);
      body.set("workspace", workspace);
      body.set("platform", platform);
      body.set("url", post.url);
      body.set("handle", name);
      body.set("published", day);
      body.set("offset", String(offset));
      body.set("count", count);
      body.set("eligible", eligible ? "yes" : "no");
      body.set("owner", owner ? "yes" : "no");
      body.set("older", older ? "yes" : "no");
      body.set("ads", ads ? "yes" : "no");
      if (proof) body.set("proof", proof);
      else if (video) body.set("recording", recording);
      const res = await fetch("/api/creator-program", {
        method: "POST", body, credentials: "same-origin", headers: { "X-Waka-Creator": "1" },
      });
      if (res.status === 401 || res.status === 403) return setError(c.changed);
      if (res.status === 409) return setError(c.duplicate);
      if (res.status === 400 || res.status === 413) return setError(c.invalidForm);
      if (res.status !== 201) throw new Error();
      const data = await res.json();
      if (!data.receipt) throw new Error();
      setReceipt(data.receipt);
    } catch {
      setError(c.failed);
    } finally {
      setPending(false);
    }
  }
  if (receipt && team) return <div role="status" className="cp-done">
    <Check size={30} aria-hidden />
    <h3>{demo ? c.demoDone : c.done}</h3>
    <p>{demo ? c.preview : c.receipt}</p>
    <div className="cp-note"><strong>{receipt}</strong><p>{c.team} · {teamLabel(team)}</p></div>
  </div>;
  return <form className="cp-flow" aria-labelledby="cp-flow-title" aria-busy={pending} onSubmit={e => {
    e.preventDefault();
    if (details) void submit();
    else if (eligible) setDetails(true);
  }}>
    <div className="cp-flow-intro">
      <h3 id="cp-flow-title">{details ? c.submission : c.checkTitle}</h3>
      <p>{details ? c.submitInfo : c.checkIntro}</p>
      {demo && <small>{c.preview}</small>}
    </div>
    <div className="cp-flow-main" tabIndex={-1} ref={bodyPane}>
      {!details && <>
        <h4>{c.where}</h4>
        {chips}
        <div className="cp-questions">{questions.map(([label, hint, reason], i) => <div key={label}>
          <div className="cp-question">
            <div><strong>{label}</strong><p>{hint}</p></div>
            <div className="cp-segment" role="group" aria-label={label}>
              {[true, false].map(answer => <button type="button" key={String(answer)} aria-pressed={answers[i] === answer}
                onClick={() => setAnswers(old => old.map((a, n) => n === i ? answer : a))}>{answer ? c.yes : c.no}</button>)}
            </div>
          </div>
          {answers[i] === false && <div className="cp-explain" role="status">
            <Lightbulb size={17} aria-hidden /><div>{reason}
              {i === 2 && <>
                <button type="button" className="cp-back" onClick={onDraft}><Sparkles size={15} aria-hidden />{c.rewrite}</button>
                {!demo && <p>{c.draftInfo}</p>}
              </>}
            </div>
          </div>}
        </div>)}</div>
      </>}
      <fieldset hidden={!details} disabled={pending || !details}>
        <div className="cp-step">
          <h4><span>1</span>{c.postSection} · {platform}</h4>
          <label>{c.url} <b>*</b>
            <input type="url" required maxLength={600} placeholder="https://" autoComplete="off" value={url}
              aria-invalid={Boolean(url && !validUrl)} onChange={e => {
                const value = e.target.value.trim();
                const next = postIdentity(value);
                if (post && post.key !== next?.key) resetEvidence();
                if (post?.key !== next?.key || postHandle(value) !== postHandle(url)) {
                  setAccountName(postHandle(value));
                  setOwner(false);
                }
                setUrl(value);
              }} />
          </label>
          {url && !validUrl && <p className="cp-error">{!post && postPlatform(url) === "TikTok" ? c.shortLink : c.wrongLink.replace("{platform}", platform)}</p>}
          {demo && <button type="button" className="cp-back cp-fill" onClick={sample}>{c.sampleLink}<ArrowRight size={14} aria-hidden /></button>}
          <label>{c.username.replace("{platform}", platform)} <b>*</b>
            <input required autoComplete="off" value={accountName} placeholder="@yourname" maxLength={101}
              onChange={e => { setAccountName(e.target.value); setOlder(false); setAds(false); setOwner(false); }} />
          </label>
          <p className={accountName && !name ? "cp-error" : "cp-hint"}>{accountName && !name ? c.wrongUser : platform === "LinkedIn" ? c.userHint : c.handleHint}</p>
          <p className="cp-reminder"><Check size={15} aria-hidden />{tag}</p>
        </div>
        <div className="cp-step">
          <h4><span>2</span>{c.reachSection}</h4>
          <div className="cp-reach-fields">
            <label>{c.date} <b>*</b>
              <input type="date" required min={range.first} max={range.today} value={day} aria-invalid={!!day && !dateValid} onChange={e => { setDay(e.target.value); setOwner(false); }} />
            </label>
            <label>{platform === "LinkedIn" ? rewards.impressions : rewards.views} <b>*</b>
              <input inputMode="numeric" placeholder="500" required value={count} aria-invalid={!!count && !result?.credits}
                onChange={e => {
                  const raw = normalizeReach(e.target.value, locale);
                  if (evidenceFor(platform, Number(raw)) !== evidence || example) clearProof();
                  setCount(raw); setOwner(false);
                }} />
            </label>
          </div>
          <div className="cp-forecast" role="status">
            {day && !dateValid ? c.dateError : !count ? c.enter.replace("{metric}", metric)
              : !result ? rewards.invalid : !result.credits ? c.low : !day ? c.checkDate
              : !validUrl ? c.wrongLink.replace("{platform}", platform)
              : <>{c.forecast}<strong>{format(result.credits)} {rewards.credits}</strong></>}
          </div>
          <p className="cp-hint"><Info size={15} aria-hidden />{c.lock}</p>
          {validUrl && dateValid && result && <p className="cp-hint"><Sparkles size={15} aria-hidden />{tier < creditSteps.length
            ? c.nextTier.replace("{reach}", format(reachSteps[platform][tier])).replace("{amount}", format(creditSteps[tier]))
            : rewards.max}</p>}
        </div>
        <div className="cp-step">
          <h4><span>3</span>{c.evidenceTitle}</h4>
          <p className="cp-hint" aria-live="polite">{rewards.byPlatform[platform].proof}</p>
          <label className="cp-upload"><Upload size={20} aria-hidden />
            <span>{example ? c.demoProof : proof?.name || (video ? c.record : evidence === "optional" ? c.optionalProof : c.proof)}
              <small>{video ? c.recordHint : c.proofHint}</small>
            </span>
            <input type="file" ref={proofField} accept={video ? "video/mp4" : "image/png,image/jpeg"}
              required={!example && evidence !== "optional" && !(video && validRecordingLink(recording))}
              onChange={e => { setSampleProof(false); setProof(e.target.files?.[0]); setRecording(""); }} />
          </label>
          {badProof && <p className="cp-error" role="alert">{video ? c.recordError : c.imageError}</p>}
          {(proof || example) && <button className="cp-back" type="button" onClick={clearProof}>{example ? c.removeSample : c.remove}</button>}
          {canUseLink && <label>{c.recordLink}
            <input type="url" autoComplete="off" maxLength={1500} placeholder="https://" value={recording}
              onChange={e => setRecording(e.target.value.trim())} />
          </label>}
          {canUseLink && recording && !validRecordingLink(recording) && <p className="cp-error">{c.linkError}</p>}
          <label className="cp-check"><input type="checkbox" required checked={owner} onChange={e => setOwner(e.target.checked)} />{c.confirm}</label>
          <label className="cp-check"><input type="checkbox" required checked={older} onChange={e => setOlder(e.target.checked)} />{c.senior}</label>
          <p className="cp-ad-hint">{c.quota}</p>
          <label className="cp-check"><input type="checkbox" checked={ads} onChange={e => setAds(e.target.checked)} />{c.ads}</label>
          <p className="cp-ad-hint">{c.adsHint}</p>
          <div className="cp-note cp-identity">
            <div><span>{c.account}</span><strong>{account.email}</strong></div>
            {account.workspaces.length === 1 && team ? <div><span>{c.team}</span><strong>{teamLabel(team)}</strong></div> :
              <label>{c.team} <b>*</b><select required value={workspace} onChange={e => setWorkspace(e.target.value)}>
                <option value="" disabled>{c.choose}</option>
                {account.workspaces.map(w => <option key={w.id} value={w.id}>{teamLabel(w)}</option>)}
              </select></label>}
            <p className="cp-team-help">{account.workspaces.length === 1 ? c.oneTeam : c.teamHelp}</p>
          </div>
          {!demo && <p className="cp-hint">{c.sendNote}</p>}
        </div>
      </fieldset>
    </div>
    {error && <p className="cp-error" role="alert">{error}</p>}
    <div className="cp-flow-end">
      {!details && <a href="#steps" onClick={onClose}>{c.how}</a>}
      <button type="button" disabled={pending} onClick={details ? () => { setDetails(false); setError(""); } : onClose}>{details ? c.back : c.cancel}</button>
      <button type="submit" className="cp-btn cp-primary" disabled={details ? !ready || pending : !eligible}>
        {!details ? c.next : pending ? c.sending : demo ? c.demoSubmit : c.send}<ArrowRight size={16} aria-hidden />
      </button>
    </div>
  </form>;
}

export function CreatorActions({ copy: c, ...reviewProps }: ReviewProps & { copy: Actions }) {
  const { submit, choose } = useCreatorSelection();
  const dialog = useRef<HTMLDialogElement>(null);
  const [starting, setStarting] = useState(false);
  const navigating = useRef(false);
  async function startDraft() {
    if (reviewProps.demo) {
      if (dialog.current?.open) setMode("draft");
      else show("draft");
      return;
    }
    if (navigating.current) return;
    navigating.current = true;
    setStarting(true);
    window.location.assign(await startCreatorDraft(reviewProps.locale));
  }
  useEffect(() => {
    const reset = () => { navigating.current = false; setStarting(false); };
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);
  const [mode, setMode] = useState<"draft" | "submit" | null>(null);
  function show(step: "draft" | "submit") {
    setMode(step);
    if (dialog.current) dialog.current.scrollTop = 0;
    dialog.current?.showModal();
  }
  useEffect(() => {
    const url = new URL(window.location.href);
    if (reviewProps.demo || url.searchParams.get("action") !== "submit") return;

    // Resume the form once after returning from sign-in.
    const frame = requestAnimationFrame(() => {
      const platform = platforms.find(name => name === url.searchParams.get("platform"));
      if (platform) choose(platform);
      url.searchParams.delete("platform");
      url.searchParams.delete("action");
      history.replaceState(history.state, "", url);
      setMode("submit");
      dialog.current?.showModal();
    });
    return () => cancelAnimationFrame(frame);
  }, [reviewProps.demo, choose]);
  return <>
    <div className="cp-actions">
      <button className="cp-btn cp-primary" disabled={starting} aria-describedby="cp-draft-info" onClick={startDraft}><PenLine size={17} aria-hidden />{starting ? c.loading : c.draft}</button>
      <button ref={submit} className="cp-btn cp-secondary" onClick={() => show("submit")}><Link2 size={18} aria-hidden />{c.submit}</button>
    </div>
    <p id="cp-draft-info" className="cp-action-note">{reviewProps.demo ? c.draftDemo : c.draftInfo}</p>
    <dialog ref={dialog} className={mode === "draft" ? "cp-dialog cp-chat-dialog" : "cp-dialog cp-submit-dialog"} aria-labelledby="cp-dialog-title" onClose={() => setMode(null)}
      onCancel={e => { if (e.currentTarget.querySelector('[aria-busy="true"]')) e.preventDefault(); }}
      onClick={e => {
        if (e.target === e.currentTarget && !e.currentTarget.querySelector(".cp-flow")) dialog.current?.close();
      }}>
      <div>
        <div className="cp-dialog-head">
          <h2 id="cp-dialog-title">{mode === "draft" ? c.chatTitle : c.submission}</h2>
          <button type="button" aria-label={c.close} onClick={() => {
            if (!dialog.current?.querySelector('[aria-busy="true"]')) dialog.current?.close();
          }}><X size={21} aria-hidden /></button>
        </div>
        {mode === "draft" && <DraftPreview c={c} rewards={reviewProps.rewards} locale={reviewProps.locale} />}
        {mode === "submit" && <Submit c={c} {...reviewProps} onDraft={startDraft} onClose={() => dialog.current?.close()} />}
      </div>
    </dialog>
  </>;
}
