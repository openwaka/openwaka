"use client";

import { createAuthClient } from "@neon/auth/next";
import { useSearchParams } from "next/navigation";
import { useState } from "react";

const authClient = createAuthClient();
const field = "mt-1.5 w-full rounded-lg border border-black/15 bg-white px-3 py-2.5 text-base text-neutral-900 outline-none focus:border-neutral-900";

export function SignInForm() {
  const denied = useSearchParams().has("denied");
  const [email, setEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(denied ? "This email has not been invited. Ask your contact for an invite, or try another email." : "");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const address = email.trim().toLowerCase();
    const result = sent
      ? await authClient.signIn.emailOtp({ email: address, otp: otp.trim() })
      : await authClient.emailOtp.sendVerificationOtp({ email: address, type: "sign-in" });
    if (result.error) setError(sent ? "That code is wrong or has expired." : "We could not send a code. Try again in a minute.");
    else if (sent) return location.assign("/");
    else setSent(true);
    setBusy(false);
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-neutral-50 p-6 text-neutral-900">
      <form onSubmit={submit} className="w-full max-w-sm rounded-2xl border border-black/10 bg-white p-7">
        <h1 className="text-xl font-semibold">Sign in</h1>
        <p className="mt-1 text-sm text-neutral-600">{sent ? `Enter the code we sent to ${email.trim()}.` : "We will email you a sign-in code."}</p>
        {sent
          ? <label className="mt-5 block text-sm font-medium">Code<input key="otp" className={field} value={otp} onChange={e => setOtp(e.target.value)} inputMode="numeric" autoComplete="one-time-code" autoFocus required /></label>
          : <label className="mt-5 block text-sm font-medium">Email<input key="email" className={field} type="email" value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" required /></label>}
        {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
        <button disabled={busy} className="mt-5 w-full rounded-lg bg-neutral-900 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-60">{busy ? "One moment…" : sent ? "Sign in" : "Email me a code"}</button>
        {sent && <button type="button" onClick={() => { setSent(false); setOtp(""); setError(""); }} className="mt-3 w-full text-sm text-neutral-600 underline">Use another email</button>}
      </form>
    </main>
  );
}
