"use client";

import { use, useEffect, useRef, useState } from "react";
import { AuthShell, AuthTitle, authButtonClass } from "@/components/auth-shell";
import { Button } from "@/components/ui/button";
import { loginHref } from "@/lib/auth/post-auth-destination";
import { CHAT_UPLOAD_MAX_FILES, ChatUploadFailed, TEAMS_FILES_MAX_BYTES, uploadChatFile } from "@waka/protocol/chat-upload-limits";
import { useLocale, type TranslationKey } from "@/lib/i18n";

type RequestInfo = { orgId: string; scope: "channel" | "groupChat"; text: string };

export default function TeamsUploadPage({ params }: { params: Promise<{ ticket: string }> }) {
  const { ticket } = use(params);
  return <UploadRequest key={ticket} ticket={ticket} />;
}

function UploadRequest({ ticket }: { ticket: string }) {
  const { t } = useLocale();
  const endpoint = `/eve/v1/teams-upload?ticket=${encodeURIComponent(ticket)}`;
  const login = loginHref(`/teams/upload/${encodeURIComponent(ticket)}`);
  const [request, setRequest] = useState<RequestInfo | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "unavailable" | "spent" | "success">("loading");
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const submission = useRef<AbortController | null>(null);
  const uploaded = useRef(new Map<File, string>());

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
        if (response.status === 401) {
          window.location.replace(login);
          return;
        }
        if (response.status !== 200) {
          setStatus("unavailable");
          return;
        }
        const info: RequestInfo = await response.json();
        setRequest(info);
        setStatus("ready");
      } catch {
        if (!controller.signal.aborted) setStatus("unavailable");
      }
    }
    void load();
    return () => {
      controller.abort();
      submission.current?.abort();
    };
  }, [endpoint, login]);

  const exceedsLimits = files.length > CHAT_UPLOAD_MAX_FILES || files.reduce((total, file) => total + file.size, 0) > TEAMS_FILES_MAX_BYTES;

  async function submit() {
    if (!request || !files.length || exceedsLimits || submission.current || status !== "ready") return;
    const controller = new AbortController();
    submission.current = controller;
    setBusy(true);
    setError(null);
    try {
      const urls: string[] = [];
      for (const file of files) {
        let url = uploaded.current.get(file);
        if (!url) {
          const upload = await uploadChatFile(request.orgId, file, { signal: controller.signal });
          url = upload.url;
          uploaded.current.set(file, url);
        }
        urls.push(url);
      }
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ urls }),
        signal: controller.signal,
      });
      switch (response.status) {
        case 202: setStatus("success"); break;
        case 401: window.location.replace(login); break;
        case 404: setStatus("unavailable"); break;
        case 409: setStatus("spent"); break;
        case 400: setError("teamsUploadInvalid"); break;
        default: setError("teamsUploadFailed");
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof ChatUploadFailed && cause.reason === "quota" ? "chatAttachmentQuota" : "teamsUploadFailed");
      }
    } finally {
      submission.current = null;
      setBusy(false);
    }
  }

  return (
    <AuthShell>
      <div className="space-y-5">
        <AuthTitle>{t("teamsUploadTitle")}</AuthTitle>
        {status !== "ready" && (
          <p role="status" className="text-sm leading-relaxed">
            {t(({ loading: "teamsUploadLoading", unavailable: "teamsUploadUnavailable", spent: "teamsUploadSpent", success: "teamsUploadSuccess" } as const)[status])}
          </p>
        )}
        {status === "ready" && request && (
          <>
            {request.text && (
              <section className="space-y-2">
                <h2 className="text-sm font-medium">{t("teamsUploadRequest")}</h2>
                <blockquote className="max-h-48 overflow-auto border-l-2 border-border pl-3 text-sm break-words whitespace-pre-wrap">{request.text}</blockquote>
              </section>
            )}
            <div className="space-y-2 rounded-md border border-warning/30 bg-warning-bg p-3 text-sm leading-relaxed">
              <p>{t(request.scope === "channel" ? "teamsUploadChannel" : "teamsUploadGroup")}</p>
              <p>{t("teamsUploadInbox")}</p>
            </div>
            <div className="space-y-2">
              <input id="teams-files" type="file" multiple disabled={busy} className="peer sr-only"
                aria-describedby="teams-limits" aria-invalid={exceedsLimits}
                onChange={(event) => {
                  setFiles(Array.from(event.currentTarget.files ?? []));
                  uploaded.current.clear();
                  setError(null);
                }} />
              <label htmlFor="teams-files" className="inline-flex cursor-pointer rounded-md border border-input px-3 py-2 text-sm font-medium peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-disabled:opacity-50">
                {t("teamsUploadChoose")}
              </label>
              <p id="teams-limits" role={exceedsLimits ? "alert" : undefined} className={exceedsLimits ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>{t("teamsUploadLimits")}</p>
              {!!files.length && <ul aria-label={t("chatAttachments")} className="max-h-40 overflow-auto text-sm">{files.map((file, index) => <li key={index} className="break-words">{file.name}</li>)}</ul>}
            </div>
            {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
            <Button type="button" className={authButtonClass} disabled={busy || !files.length || exceedsLimits} onClick={submit}>
              {t(busy ? "teamsUploadSubmitting" : "teamsUploadSubmit")}
            </Button>
          </>
        )}
      </div>
    </AuthShell>
  );
}
