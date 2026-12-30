"use client";

import { useEffect, useState } from "react";
import { Webhook } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLocale } from "@/lib/i18n";
import { WebhookGuide } from "@/components/webhook-guide";
import { useCopy } from "@/lib/use-copy";

type Credential = { url: string; secret?: string };

function CopyField({ label, value }: { label: string; value: string }) {
  const { t } = useLocale();
  const { copy, copied } = useCopy();
  return <div>
    <div className="mb-1 flex items-center justify-between gap-2">
      <span className="text-sm font-medium">{label}</span>
      <Button size="sm" variant="ghost" onClick={() => copy(value, label)}>{t(copied ? "chatCopied" : "chatCopyReply")}</Button>
    </div>
    <code className="block select-all rounded-lg bg-muted p-3 text-sm break-all">{value}</code>
  </div>;
}

export function Reveal({ token, initial }: { token: string; initial: "ready" | "expired" | "missing" | "login" | "used" }) {
  const { t } = useLocale();
  const [state, setState] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [credential, setCredential] = useState<Credential>();
  useEffect(() => {
    if (state !== "login") return;
    // Sign in separately so the setup token never appears in an authentication redirect.
    const recheck = () => window.location.reload();
    window.addEventListener("focus", recheck);
    return () => window.removeEventListener("focus", recheck);
  }, [state]);
  async function reveal() {
    setBusy(true);
    setError(false);
    try {
      const res = await fetch("/api/webhook-setup/" + encodeURIComponent(token) + "/reveal", { method: "POST", cache: "no-store" });
      if (res.status === 410) setState("expired");
      else if (res.status === 404) setState("missing");
      else if (res.status === 401) setState("login");
      else if (res.ok) setCredential(await res.json());
      else setError(true);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return <main className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center px-4 py-10">
    <div className="space-y-5 rounded-xl border border-border bg-card p-6 sm:p-8">
      <Webhook className="size-6 text-muted-foreground" />
      <h1 className="text-xl font-semibold">{t(state === "used" ? "eventUsed" : state === "expired" ? "eventExpired" : state === "missing" ? "eventNotFound" : "eventSetup")}</h1>
      {state === "login" ? <a className="text-primary underline" href="/login" target="_blank" rel="noreferrer">{t("signedOutCta")}</a>
        : state !== "ready" ? <p>{t("eventRefresh")}</p> : credential ? <>
          <p className="text-sm text-muted-foreground">{t("eventPrivate")}</p>
          <CopyField label={t("eventUrl")} value={credential.url} />
          {credential.secret && <>
            <CopyField label={t("eventSignature")} value="X-Waka-Signature: sha256=<hex>" />
            <CopyField label={t("eventSecret")} value={credential.secret} />
          </>}
          <WebhookGuide url={credential.url} shared={!credential.secret}
            credential={credential.secret ?? new URL(credential.url).searchParams.get("token") ?? undefined} />
        </> : <>
          <p className="text-sm text-muted-foreground">{t("eventOnce")}</p>
          <Button disabled={busy} onClick={reveal}>{t("eventReveal")}</Button>
          {error && <p role="alert">{t("errorGeneric")}</p>}
        </>}
    </div>
  </main>;
}
