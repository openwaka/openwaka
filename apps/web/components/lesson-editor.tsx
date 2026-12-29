"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Download, FlaskConical, LockKeyhole, MessageSquareText } from "lucide-react";

import { useWorkbenchOrg } from "@/components/workbench-state";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth/client";
import { stageChatFile } from "@/lib/chat-handoff";
import { useLocale } from "@/lib/i18n";

type Draft = { text: string; version: string };

export function LessonEditor({ id }: { id: string }) {
  const { orgId } = useWorkbenchOrg();
  const userId = authClient.useSession().data?.user.id;
  if (!orgId || !userId) return null;
  return <Editor key={[id, orgId, userId].join(":")} id={id} orgId={orgId} userId={userId} />;
}

function Editor({ id, orgId, userId }: { id: string; orgId: string; userId: string }) {
  const { t } = useLocale();
  const router = useRouter();
  const url = "/api/orgs/" + encodeURIComponent(orgId) + "/lessons/" + encodeURIComponent(id);
  const [draft, setDraft] = React.useState<Draft | null>();
  const [text, setText] = React.useState("");
  const [status, setStatus] = React.useState<"idle" | "saving" | "saved" | "failed" | "conflict">("idle");
  const [sample, setSample] = React.useState("");
  const [running, setRunning] = React.useState(false);
  const [preview, setPreview] = React.useState("");
  const [problem, setProblem] = React.useState<"lessonCredits" | "lessonTryFailed">();
  const dirty = draft && draft.text !== text;

  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void fetch(url, { signal, cache: "no-store" }).then(async response => {
      const data: Draft | null = response.ok ? await response.json() : null;
      if (!signal.aborted) {
        setDraft(data);
        setText(data?.text ?? "");
      }
    }).catch(() => { if (!signal.aborted) setDraft(null); });
    return () => controller.abort();
  }, [url]);

  React.useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  async function save() {
    if (!draft || !dirty || status === "saving") return;
    setStatus("saving");
    try {
      const response = await fetch(url, { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: draft.version, text }) });
      if (!response.ok) {
        setStatus(response.status === 409 ? "conflict" : "failed");
        return;
      }
      setDraft({ text, version: (await response.json()).version });
      setStatus("saved");
    } catch {
      setStatus("failed");
    }
  }

  function resetPreview() {
    setProblem(undefined);
    setPreview("");
  }

  async function rehearse() {
    if (!draft || dirty || running || !sample.trim() || status === "conflict") return;
    resetPreview();
    setRunning(true);
    try {
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: draft.version, sample }) });
      if (response.status === 409) setStatus("conflict");
      else if (!response.ok) setProblem(response.status === 402 ? "lessonCredits" : "lessonTryFailed");
      else setPreview((await response.json()).preview);
    } catch {
      setProblem("lessonTryFailed");
    } finally {
      setRunning(false);
    }
  }

  function file() {
    return new File([text], "SKILL.md", { type: "text/markdown" });
  }

  function download() {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(file());
    link.download = "SKILL.md";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  const message = { idle: "", saving: t("lessonSaving"), saved: t("lessonSaved"), failed: t("lessonFailed"), conflict: t("lessonConflict") }[status];
  return (
    <section className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-5 py-8 md:py-12">
      <header className="flex flex-col gap-2">
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground"><LockKeyhole size={14} />{t("lessonPrivate")}</div>
        <h1 className="text-2.5xl font-semibold tracking-tight">{t("lessonTitle")}</h1>
      </header>
      {!draft ? <p role="status">{draft === null ? t("lessonUnavailable") : t("lessonLoading")}</p> : <>
        <label htmlFor="lesson" className="text-sm leading-relaxed text-muted-foreground">{t("lessonHelp")}</label>
        <textarea id="lesson" value={text} readOnly={running || status === "saving"} onChange={event => {
          resetPreview();
          setText(event.target.value);
          if (status !== "conflict") setStatus("idle");
        }} className="min-h-[42vh] w-full resize-y rounded-xl border border-border bg-background p-4 font-mono text-sm leading-6 focus-visible:outline-2 focus-visible:outline-ring" />
        <div className="flex flex-wrap items-center gap-3">
          <Button disabled={!dirty || !text.trim() || status === "saving" || status === "conflict"} onClick={save}>{t("lessonSave")}</Button>
          <Button variant="outline" onClick={download}><Download aria-hidden />SKILL.md</Button>
          <span role="status" className="text-sm">{message}</span>
        </div>
        <section aria-labelledby="rehearsal" className="flex flex-col gap-3 rounded-xl border bg-muted/25 p-4 sm:p-5">
          <h2 id="rehearsal" className="flex items-center gap-2 font-semibold"><FlaskConical size={17} aria-hidden />{t("lessonTry")}</h2>
          <p className="text-sm leading-relaxed text-muted-foreground">{t("lessonScope")}</p>
          <textarea aria-label={t("lessonSample")} placeholder={t("lessonHint")} value={sample} readOnly={running}
            className="min-h-24 w-full resize-y rounded-lg border bg-background p-3 text-sm leading-6 focus-visible:outline-2 focus-visible:outline-ring"
            maxLength={8000} onChange={event => { setSample(event.target.value); resetPreview(); }} />
          <div className="flex flex-wrap items-center gap-3">
            <Button disabled={!sample.trim() || running || !!dirty || status === "conflict" || status === "saving"} onClick={rehearse}>
              {t(running ? "lessonRunning" : "lessonRun")}
            </Button>
            {dirty && <span className="text-sm text-muted-foreground">{t("lessonTrySave")}</span>}
          </div>
          {problem && <p role="alert" className="text-sm text-destructive">{t(problem)}</p>}
          {preview && <div role="status" className="rounded-lg border bg-background p-4">
            <h3 className="text-sm font-semibold">{t("lessonResult")}</h3>
            <pre className="mt-2 whitespace-pre-wrap font-sans text-sm leading-6 [overflow-wrap:anywhere]">{preview}</pre>
          </div>}
        </section>
        <div className="flex flex-col items-start gap-3 border-t pt-5 sm:flex-row sm:items-center">
          <Button variant="outline" disabled={!!dirty || running || status === "conflict" || status === "saving"} onClick={() =>
            router.push(stageChatFile({ orgId, userId, file: file(), prompt: t("lessonPrompt") }))}>
            <MessageSquareText aria-hidden />{t("lessonUse")}
          </Button>
          <p className="text-sm leading-relaxed text-muted-foreground">{t("lessonReal")}</p>
        </div>
      </>}
    </section>
  );
}
