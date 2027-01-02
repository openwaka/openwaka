"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { CredentialFields } from "@/components/custom-api-form";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { WakaMark } from "@/components/waka-mark";
import { sendJson } from "@/lib/api/real-client";
import type { CustomApiView } from "@/lib/custom-api";
import { useLocale } from "@/lib/i18n";

type Setup = { api: CustomApiView; expiresAt: string };

export function connectApiErrorKey(status: number, error?: string | null) {
  if (status === 410) return "apiExpired" as const;
  if (status === 403) return error === "member_custom_tools_disabled" ? "mcpErrorPersonalDisabled" as const : "apiForbidden" as const;
  return "connectorLoadError" as const;
}

export function ConnectApi({ token }: { token: string }) {
  const { t, locale } = useLocale();
  const url = "/api/connect-api/" + encodeURIComponent(token);
  const [data, setData] = useState<Setup>();
  const [status, setStatus] = useState<number>();
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [chatGoesOn, setChatGoesOn] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void sendJson(url, "GET").then(({ status, body }) => {
      if (cancelled) return;
      if (status === 200) {
        setData(body as Setup);
        setErrorCode(null);
      } else {
        setErrorCode(typeof body?.error === "string" ? body.error : null);
      }
      setStatus(status);
    });
    return () => { cancelled = true; };
  }, [url]);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    const response = await sendJson(url, "POST", Object.fromEntries(new FormData(event.currentTarget)));
    setSaving(false);
    setChatGoesOn((response.body as { chatGoesOn?: boolean } | null)?.chatGoesOn === true);
    setErrorCode(response.status === 200 ? null : typeof response.body?.error === "string" ? response.body.error : null);
    setStatus(response.status === 200 ? 201 : response.status);
  }
  return <main className="mx-auto grid min-h-dvh max-w-lg content-center gap-5 px-5 py-10 text-sm">
    <WakaMark className="size-9" />
    {status === undefined ? <Skeleton className="h-56" /> :
      status === 401 ? <Link className={buttonVariants()} href={`/login?next=${encodeURIComponent("/connect-api/" + token)}`}>{t("connectSignInToContinue")}</Link> :
      status === 403 || status === 410 || !data ? <h1 className="text-xl font-semibold">{t(connectApiErrorKey(status, errorCode))}</h1> :
      status === 201 ? <>
        <h1 className="text-xl font-semibold">{t("apiConnected", { name: data.api.name })}</h1>
        <p>{t(chatGoesOn ? "connectChatGoesOn" : "connectChatEnded")}</p>
      </> :
      <form onSubmit={submit} className="grid min-w-0 gap-5">
        <h1 className="break-words text-2xl font-semibold">{t("connectorDialogConnect", { name: data.api.name })}</h1>
        <div className="grid gap-2 rounded-xl border border-border bg-card p-4">
          <strong className="break-all font-medium">{data.api.baseUrl}</strong>
          <p>{data.api.allowedMethods.join(" · ")}</p>
          <p className="text-muted-foreground">{t("apiExpiry", { date: new Date(data.expiresAt).toLocaleString(locale) })}</p>
        </div>
        <p>{t("apiReview")}</p>
        <CredentialFields auth={data.api.authType} />
        {status !== 200 && <p role="alert" className="text-destructive">{t("apiInvalid")}</p>}
        <Button type="submit" disabled={saving}>{t("save")}</Button>
      </form>}
  </main>;
}
