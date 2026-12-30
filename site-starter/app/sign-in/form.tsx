"use client";

import { createAuthClient } from "@neon/auth/next";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { copy } from "./copy";

const authClient = createAuthClient();

export function SignInForm({ site, lang }: { site?: string; lang: keyof typeof copy }) {
  const text = copy[lang];
  const denied = useSearchParams().has("denied");
  const [email, setEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(denied ? text.denied : "");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const address = email.trim().toLowerCase();
    // An empty or unreadable answer rejects. Show it as a failure instead of leaving the button busy.
    const result = await (sent
      ? authClient.signIn.emailOtp({ email: address, otp: otp.trim() })
      : authClient.emailOtp.sendVerificationOtp({ email: address, type: "sign-in" })).catch(() => ({ error: true }));
    if (result.error) setError(sent ? text.badCode : text.notSent);
    else if (sent) return location.assign("/");
    else setSent(true);
    setBusy(false);
  }

  return (
    <main lang={lang} className="flex min-h-dvh items-center justify-center bg-background p-4 text-foreground sm:p-6">
      <form onSubmit={submit} className="w-full max-w-sm rounded-2xl border border-border bg-card p-6">
        <h1 className="font-heading text-xl font-semibold wrap-anywhere">{site ?? text.signIn}</h1>
        <p className="mt-1 text-sm text-muted-foreground wrap-anywhere">{sent ? text.sent.replace("{email}", () => email.trim()) : text.intro}</p>
        {sent
          ? <label className="mt-5 block text-sm font-medium">{text.code}<Input key="otp" className="mt-1.5 h-10 font-normal" value={otp} onChange={e => setOtp(e.target.value)} inputMode="numeric" autoComplete="one-time-code" autoFocus required /></label>
          : <label className="mt-5 block text-sm font-medium">{text.email}<Input key="email" className="mt-1.5 h-10 font-normal" type="email" value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" required /></label>}
        {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
        <Button type="submit" size="lg" disabled={busy} className="mt-5 w-full">{busy ? text.wait : sent ? text.signIn : text.send}</Button>
        {sent && <Button variant="ghost" onClick={() => { setSent(false); setOtp(""); setError(""); }} className="mt-2 w-full text-muted-foreground">{text.other}</Button>}
      </form>
    </main>
  );
}
