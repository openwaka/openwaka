"use client";

import { trackProductEvent } from "@/lib/analytics/product-client";
import { accessFailureReason } from "@/lib/analytics/access-reason";
import { signInStarted, signInFailed } from "@/lib/analytics/access-flow";

import { useEffect, useId, useRef, useState } from "react";

import { AuthTitle, authButtonClass, authInputClass } from "@/components/auth-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { authClient } from "@/lib/auth/client";
import type { LegalLinks } from "@/lib/auth/legal-links";
import { errorCopyKey } from "@/lib/error-copy";
import { browserTimeZone } from "@/lib/time-zone";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { cn } from "cn";

/** Match emailOTP's default otpLength in auth.ts. */
const CODE_LENGTH = 6;
/** Minimum resend interval. The server also limits requests per IP (5 per 10 minutes) and emails per address (5 per hour). */
const RESEND_COOLDOWN_MS = 30_000;

function looksLikeEmail(value: string): boolean {
  const at = value.indexOf("@");
  return at > 0 && at < value.length - 1 && !/\s/.test(value);
}

const labelClass = "text-[13px] font-medium";

/**
 * Single-screen email sign-in. Continue sends a six-digit code and reveals the code field below the now read-only
 * address. Change reopens the email field.
 * Submit automatically after six digits or manually with Continue. Better Auth registers new addresses (emailOTP
 * in lib/auth/auth.ts).
 * On success, onSignedIn lets the caller choose the destination. Use above for provider buttons or inviter
 * details.
 * lockEmail fixes the address for invitations. autoFocusEmail focuses the email field when there are no provider
 * buttons.
 * submitLabel customizes the code-step button (Join team on invite and join pages).
 * Returning to the same email within 30 seconds reopens the code field without sending another message.
 */
export function EmailCodeSignIn({
  title,
  above,
  initialEmail = "",
  lockEmail = false,
  autoFocusEmail = false,
  submitLabel,
  legal,
  onSignedIn,
  approvalToken,
}: {
  title: React.ReactNode;
  above?: React.ReactNode;
  initialEmail?: string;
  lockEmail?: boolean;
  autoFocusEmail?: boolean;
  submitLabel?: string;
  /** The deployment's legal pages; without either the consent sentence is not shown. */
  legal?: LegalLinks;
  onSignedIn: () => void | Promise<void>;
  /** Resolve the applicant's address on the server; initialEmail is only its masked display. */
  approvalToken?: string;
}) {
  const { locale, t } = useLocale();
  const emailId = useId();
  const codeId = useId();
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState(initialEmail);
  const [code, setCode] = useState("");
  const [pending, setPending] = useState<"send" | "resend" | "verify" | null>(null);
  const [errorKey, setErrorKey] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<TranslationKey | null>(null);
  // Track the last send time and count per lowercased email. Each address has its own cooldown, and a resend invalidates the previous code.
  const [sends, setSends] = useState<Record<string, { lastAt: number; count: number }>>({});
  // After TOO_MANY_ATTEMPTS the server deletes the code. Wait for a resend before submitting again.
  const [exhaustedFor, setExhaustedFor] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const emailKey = email.trim().toLowerCase();
  const resendAt = (sends[emailKey]?.lastAt ?? 0) + RESEND_COOLDOWN_MS;
  const resent = (sends[emailKey]?.count ?? 0) > 1;
  const exhausted = exhaustedFor === emailKey;
  const emailInput = useRef<HTMLInputElement>(null);
  const codeInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (step !== "code" || now >= resendAt) return;
    const timer = window.setTimeout(() => setNow(Date.now()), 1000);
    return () => window.clearTimeout(timer);
  }, [now, resendAt, step]);

  async function sendCode(resend: boolean): Promise<boolean> {
    const target = email.trim();
    const result = await authClient.emailOtp.sendVerificationOtp({ email: target, type: "sign-in" },
      approvalToken ? { headers: { "x-waka-approval-token": approvalToken } } : undefined);
    trackProductEvent("waka_code_requested", { purpose: "sign_in", resend, outcome: result.error ? "rejected" : "accepted", ...(result.error && { reason: accessFailureReason(result.error) }) });
    if (result.error) {
      if (!resend) signInFailed("email_code", "request_code", result.error);
      const key = errorCopyKey(result.error);
      // BotID's bot check (the captcha plugin in auth.ts) is the only source of 403s on the code endpoint.
      if (key === "errorForbidden") setErrorKey("loginErrorBotCheck");
      else setErrorKey(key === "errorGeneric" || key === "errorServer" ? "loginErrorSendCode" : key);
      return false;
    }
    const sentAt = Date.now();
    const key = target.toLowerCase();
    setNow(sentAt);
    setSends((previous) => ({ ...previous, [key]: { lastAt: sentAt, count: (previous[key]?.count ?? 0) + 1 } }));
    if (exhaustedFor === key) setExhaustedFor(null);
    return true;
  }

  async function submitEmail() {
    if (!looksLikeEmail(email.trim())) {
      setErrorKey("loginErrorInvalidEmail");
      return;
    }
    const current = Date.now();
    if (current < resendAt) {
      // The address is still on cooldown. Return to code entry with the existing code.
      setNow(current);
      setCode("");
      setStep("code");
      return;
    }
    setPending("send");
    signInStarted("email_code");
    const sent = await sendCode(false);
    setPending(null);
    if (!sent) return;
    setCode("");
    setStep("code");
  }

  async function verify(value: string) {
    if (pending || exhausted) return;
    setErrorKey(null);
    setNotice(null);
    setPending("verify");
    const zone = browserTimeZone();
    const result = await authClient.signIn.emailOtp({
      email: email.trim(),
      otp: value,
      // First sign-in also registers the user. Save the browser time zone and page language, deferring unrecognized time zones until the workbench opens.
      ...(zone ? { timeZone: zone } : {}),
      locale,
    }, approvalToken ? { headers: { "x-waka-approval-token": approvalToken } } : undefined);
    if (result.error) {
      setPending(null);
      signInFailed("email_code", "verify_code", result.error);
      const mapped = errorCopyKey(result.error);
      const key = mapped === "errorGeneric" ? "loginErrorCodeInvalid" : mapped;
      if (key === "loginErrorCodeAttempts") setExhaustedFor(emailKey);
      // A resend invalidates earlier codes. Prompt for the most recent email.
      setErrorKey(key === "loginErrorCodeInvalid" && resent ? "loginErrorCodeNotLatest" : key);
      setCode("");
      codeInput.current?.focus();
      return;
    }
    // Keep the verifying state after success until the caller navigates away.
    await onSignedIn();
    setPending(null);
  }

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setErrorKey(null);
    setNotice(null);
    if (step === "email") {
      void submitEmail();
      return;
    }
    if (exhausted) setErrorKey("loginErrorCodeAttempts");
    else if (code.length === CODE_LENGTH) void verify(code);
    else {
      setErrorKey("loginErrorCodeIncomplete");
      codeInput.current?.focus();
    }
  }

  async function onResend() {
    // After too many guesses the code is gone, so allow an immediate resend. The server still rate-limits sends per IP.
    if (pending || (now < resendAt && !exhausted)) return;
    setErrorKey(null);
    setNotice(null);
    setPending("resend");
    const sent = await sendCode(true);
    setPending(null);
    if (sent) {
      setCode("");
      setNotice("loginResent");
      codeInput.current?.focus();
    }
  }

  function onChangeEmail() {
    setStep("email");
    setCode("");
    setErrorKey(null);
    setNotice(null);
    emailInput.current?.focus();
  }

  const codeStep = step === "code";
  const waitSeconds = exhausted ? 0 : Math.max(0, Math.ceil((resendAt - now) / 1000));
  const messageId = `${codeId}-message`;
  // After too many guesses, keep prompting for a new code and block further submissions until resend.
  const shownError = errorKey ?? (codeStep && exhausted ? "loginErrorCodeAttempts" : null);

  return (
    <div className="flex flex-col gap-7">
      <AuthTitle>{title}</AuthTitle>
      <div className="flex flex-col gap-4">
        {above}
        <form className="flex flex-col gap-4" noValidate onSubmit={onSubmit}>
          <div className="flex flex-col gap-2">
            <label htmlFor={emailId} className={labelClass}>
              {t("loginEmailLabel")}
            </label>
            <div className="relative">
              <Input
                ref={emailInput}
                id={emailId}
                className={cn(authInputClass, (codeStep || lockEmail) && "text-muted-foreground", codeStep && !lockEmail && "pr-20")}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                readOnly={codeStep || lockEmail}
                name="email"
                type="email"
                placeholder="name@company.com"
                autoComplete="email"
                autoFocus={autoFocusEmail}
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={errorKey === "loginErrorInvalidEmail" || undefined}
                required
              />
              {codeStep && !lockEmail ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="absolute top-1/2 right-1.5 -translate-y-1/2"
                  disabled={pending === "verify"}
                  onClick={onChangeEmail}
                >
                  {t("loginChangeEmail")}
                </Button>
              ) : null}
            </div>
          </div>
          {codeStep ? (
            <div className="auth-mode-in flex flex-col gap-2">
              <div className="flex items-center justify-between gap-3">
                <label htmlFor={codeId} className={labelClass}>
                  {t("loginCodeLabel")}
                </label>
                <button
                  type="button"
                  className="text-[13px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:text-subtle-foreground disabled:no-underline"
                  disabled={pending !== null || waitSeconds > 0}
                  onClick={() => void onResend()}
                >
                  {waitSeconds > 0 ? t("loginResendIn", { seconds: String(waitSeconds) }) : t("loginResend")}
                </button>
              </div>
              <CodeBoxes
                id={codeId}
                inputRef={codeInput}
                value={code}
                disabled={pending === "verify"}
                invalid={Boolean(shownError)}
                describedBy={shownError || notice ? messageId : undefined}
                onChange={(digits) => {
                  setCode(digits);
                  if (errorKey) setErrorKey(null);
                  if (digits.length === CODE_LENGTH && !exhausted) void verify(digits);
                }}
              />
            </div>
          ) : null}
          {shownError ? (
            <p id={messageId} role="alert" className="text-sm text-destructive">
              {t(shownError)}
            </p>
          ) : notice ? (
            <p id={messageId} role="status" className="text-sm text-muted-foreground">
              {t(notice)}
            </p>
          ) : null}
          <Button
            type="submit"
            className={authButtonClass}
            disabled={pending === "send" || pending === "verify" || (codeStep && exhausted)}
            aria-busy={pending === "send" || pending === "verify"}
          >
            {pending === "send"
              ? t("loginSending")
              : pending === "verify"
                ? t("loginVerifying")
                : codeStep
                  ? (submitLabel ?? t("loginContinue"))
                  : t("loginContinueEmail")}
          </Button>
        </form>
        {legal ? <LegalNotice legal={legal} /> : null}
      </div>
    </div>
  );
}

/** "By continuing, you agree to …", naming and linking only the legal pages this deployment has. */
export function LegalNotice({ legal }: { legal: LegalLinks }) {
  const { t } = useLocale();
  const key = legal.terms ? (legal.privacy ? "loginLegal" : "loginLegalTerms") : legal.privacy ? "loginLegalPrivacy" : null;
  if (!key) return null;
  const links: Record<string, { href: string | null; label: string }> = {
    "{terms}": { href: legal.terms, label: t("loginTermsLink") },
    "{privacy}": { href: legal.privacy, label: t("loginPrivacyLink") },
  };
  return (
    <p className="text-center text-xs text-muted-foreground">
      {t(key).split(/(\{terms\}|\{privacy\})/).map((part, index) => {
        const link = links[part];
        if (!link?.href) return part;
        return (
          <a key={index} href={link.href} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
            {link.label}
          </a>
        );
      })}
    </p>
  );
}

/**
 * One transparent input covers the six display cells and handles paste (including spaces and hyphens),
 * one-time-code autofill and backspace.
 * Screen readers use the input. Make it read-only during verification so it retains focus on failure.
 */
function CodeBoxes({
  id,
  inputRef,
  value,
  disabled,
  invalid,
  describedBy,
  onChange,
}: {
  id: string;
  inputRef: React.RefObject<HTMLInputElement | null>;
  value: string;
  disabled: boolean;
  invalid: boolean;
  describedBy?: string;
  onChange: (digits: string) => void;
}) {
  const [focused, setFocused] = useState(false);
  const active = Math.min(value.length, CODE_LENGTH - 1);
  return (
    <div className={cn("relative grid grid-cols-6 gap-2", disabled && "opacity-60")}>
      {Array.from({ length: CODE_LENGTH }, (_, index) => (
        <span
          key={index}
          aria-hidden
          className={cn(
            "flex h-14 items-center justify-center rounded-lg border bg-card text-2xl font-semibold text-foreground tabular-nums transition-colors",
            invalid ? "border-destructive" : focused && index === active ? "border-ring ring-1 ring-ring" : "border-input",
          )}
        >
          {value[index] ?? ""}
        </span>
      ))}
      <input
        ref={inputRef}
        id={id}
        className="absolute inset-0 size-full border-0 bg-transparent p-0 text-base text-transparent caret-transparent outline-none selection:bg-transparent read-only:cursor-default"
        value={value}
        onChange={(event) => onChange(event.target.value.replace(/\D/g, "").slice(0, CODE_LENGTH))}
        onFocus={() => setFocused(true)}
        onSelect={(event) => {
          // Keep the hidden caret at the end so arrow keys, Home and drag selection cannot insert a digit in the middle.
          const input = event.currentTarget;
          const end = input.value.length;
          if (input.selectionStart !== end || input.selectionEnd !== end) input.setSelectionRange(end, end);
        }}
        onBlur={() => setFocused(false)}
        name="code"
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        autoFocus
        readOnly={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        required
      />
    </div>
  );
}
