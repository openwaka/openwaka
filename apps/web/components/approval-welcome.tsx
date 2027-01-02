"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { SetallLogo } from "./setall-logo";
import { EmailCodeSignIn } from "./email-code-sign-in";
import { SocialSignIn, anySocialProvider, useSocialCallbackError } from "./social-sign-in";
import { approvalCopy } from "@/lib/approval-copy";
import { earlyAccessCopy } from "@/lib/early-access-copy";
import { authClient } from "@/lib/auth/client";
import { createOrganizationRetryingSlugCollision } from "@/lib/auth/org-slug";
import type { SocialProviders } from "@/lib/auth/social-providers";
import { browserTimeZone } from "@/lib/time-zone";
import { localePrefix } from "@/i18n/routing";
import type { Locale } from "@/lib/locale";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { ApprovalCelebration } from "./approval-celebration";
import "./approval-welcome.css";

type Application = { key: string; company: string; email: string; account: "signed_out" | "matching" | "wrong"; hasTeam: boolean; canCreate: boolean; oldAccount: boolean };

export function ApprovalWelcome({ token, state, locale, providers, application: a }: {
  token: string; state: "valid" | "unknown" | "expired" | "used"; locale: Locale; providers: SocialProviders; application: Application | null;
}) {
  const c = approvalCopy[locale], e = earlyAccessCopy[locale];
  const signedIn = a?.account === "matching";
  const [choice, setChoice] = useState(a?.hasTeam ?? false);
  const [allowed, setAllowed] = useState(a?.canCreate ?? false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [failed, setFailed] = useState(false);
  const [wrong, setWrong] = useState(a?.account === "wrong");
  const [socialError, setSocialError] = useSocialCallbackError();
  const intent = a ? `waka-approval-activate:${a.key}` : "";
  const format = (text: string) => text.replace("{company}", a?.company ?? "").replace("{email}", a?.email ?? "");

  async function activate(confirm = false) {
    if (!a || pending.current) return;
    pending.current = true; setBusy(true); setFailed(false);
    try {
      const timeZone = browserTimeZone();
      const created = await createOrganizationRetryingSlugCollision(slug => authClient.organization.create({
        name: a.company, slug, ...(timeZone ? { timeZone } : {}),
      }, { headers: { "x-waka-approval-token": token, ...(confirm ? { "x-waka-approval-new-team": "confirmed" } : {}) } }), a.company);
      if (created.error) {
        if (created.error.code === "APPROVAL_USED") { window.location.reload(); return; }
        if (created.error.code === "APPROVAL_TEAM_CHOICE") { setChoice(true); return; }
        if (created.error.code === "APPROVAL_ACCOUNT") { setWrong(true); return; }
        if (created.error.code === "APPROVAL_EXPIRED") { window.location.reload(); return; }
        if (created.error.code === "APPROVAL_INELIGIBLE") { window.location.reload(); return; }
        if (["USER_TEAM_LIMIT_REACHED", "TEAM_LIMIT_REACHED"].includes(created.error.code ?? "")) { setAllowed(false); return; }
        throw new Error("Team unavailable");
      }
      if (!created.data?.id) throw new Error("Team unavailable");
      // The destination activates only this team's membership, also after an interrupted response or another tab's claim.
      window.location.assign(`/chat?org=${encodeURIComponent(created.data.id)}`);
    } catch { setFailed(true); }
    finally { pending.current = false; setBusy(false); }
  }
  const continueOAuth = useEffectEvent(() => { void activate(); });
  useEffect(() => {
    if (!a || a.account !== "matching" || a.oldAccount) return;
    let cancelled = false;
    try {
      if (!sessionStorage.getItem(intent)) return;
      queueMicrotask(() => {
        if (cancelled) return;
        sessionStorage.removeItem(intent);
        if (!a.hasTeam) continueOAuth();
      });
    } catch { /* Without storage, the explicit activation button remains available. */ }
    return () => { cancelled = true; };
  }, [a, intent]);
  useEffect(() => { if (wrong) trackProductEvent("waka_approval_wrong_account"); }, [wrong]);

  return <div className="editorial ea-page aw-page" lang={locale}>
    <header className="ea-header"><a className="ea-brand" href={localePrefix(locale) || "/"}><SetallLogo /></a></header>
    {a ? <>
      <ApprovalCelebration visitKey={a.key} />
      <main className="ea-main aw-main">
        <section className="ea-lead aw-lead">
          <Image className="aw-art" src="/early-access/approval-celebration.webp" width={610} height={450} alt="" priority />
          <h1>{c.congratulations}<br /><em>{format(c.accepted)}</em></h1>
          <p>{c.detail}</p>
          <div className="ea-ticket aw-ticket"><div><strong>{e.amount}</strong><span>{e.creditNote}</span></div>
            <span className="ea-stub"><span className="aw-stamp">{c.approved}</span></span>
            <button className="aw-replay" type="button" aria-label={c.replay} />
          </div>
          <span className="sr-only" role="status">{c.congratulations} {format(c.accepted)}</span>
        </section>
        <section className="ea-card aw-card">
          <h2>{c.activate}</h2><p>{format(c.account)}</p>
          {wrong ? <><p role="alert">{format(c.wrong)}</p><button className="ea-primary" disabled={busy} onClick={async () => { setBusy(true); await authClient.signOut(); window.location.reload(); }}>{c.switchAccount}</button></>
          : a.oldAccount ? <><p>{e.old}</p><Link href="/orgs">{c.teams}</Link></>
          : <>
            {signedIn ? <>
              {choice && <p>{c.choice}</p>}
              {!allowed && <p>{c.limit}</p>}
              {allowed && <button className="ea-primary" disabled={busy} onClick={() => void activate(choice)}>{busy ? c.working : c.create}</button>}
              {(choice || !allowed) && <Link className="aw-teams" href="/orgs">{c.teams}</Link>}
            </> : <>
              <EmailCodeSignIn title={null} initialEmail={a.email} lockEmail approvalToken={token} onSignedIn={() => {
                try { sessionStorage.setItem(intent, "1"); } catch { /* Explicit activation is the fallback. */ }
                window.location.reload();
              }} />
              {anySocialProvider({ ...providers, aisa: false }) && <div className="aw-social"><p>{c.other}</p><SocialSignIn providers={{ ...providers, aisa: false }} callbackURL={`/welcome/${token}`} errorKey={socialError} onError={setSocialError}
                onRedirect={() => { try { sessionStorage.setItem(intent, "1"); } catch { /* Explicit activation is the fallback. */ } }} /></div>}
            </>}
            {failed && <p className="ea-error" role="alert">{c.failed}</p>}
          </>}
        </section>
      </main>
    </> : <main className="aw-broken"><h1>{state === "expired" ? e.expiredTitle : e.broken}</h1><p>{state === "expired" ? e.expired : e.brokenDetail}</p>
      <section className="ea-card"><a className="ea-primary" href={state === "expired" ? `${localePrefix(locale)}/apply` : "/login"}>{state === "expired" ? e.apply : e.signIn}</a><h2>{e.colleague}</h2><p>{e.invitation}</p></section>
    </main>}
  </div>;
}
