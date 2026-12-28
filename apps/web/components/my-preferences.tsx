"use client";

import Link from "next/link";
import { LockKeyhole } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useLocale } from "@/lib/i18n";

type Preferences = { disabled: true } | { disabled?: false; entries: string[] | null; notes: string | null };

export function MyPreferences({ orgId }: { orgId: string }) {
  const { t } = useLocale();
  const [data, setData] = useState<Preferences>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const response = await fetch(`/api/orgs/${encodeURIComponent(orgId)}/my-preferences`, {
        cache: "no-store", signal: controller.signal,
      });
      if (!response.ok) throw new Error("Preferences unavailable");
      return response.json() as Promise<Preferences>;
    }
    load().catch(() => ({ entries: null, notes: null } as const)).then(result => {
      if (!controller.signal.aborted) setData(result);
    });
    return () => controller.abort();
  }, [orgId, attempt]);

  if (!data) return <Skeleton className="h-36 w-full" />;
  if (data.disabled) return <p>{t("prefDisabled")}</p>;
  const { entries, notes } = data;
  const empty = entries?.length === 0 && notes?.trim() === "";
  const failure = (
    <div role="alert" className="flex items-center gap-3">
      {t("prefFailed")}
      <Button size="sm" variant="outline" onClick={() => { setData(undefined); setAttempt(n => n + 1); }}>{t("retry")}</Button>
    </div>
  );

  return (
    <div className="ph-no-capture mx-auto max-w-3xl divide-y divide-border text-sm leading-relaxed" data-ph-no-capture="">
      <header className="flex flex-wrap items-center justify-between gap-2 pb-5">
        <h1 className="text-lg font-semibold">{t("prefHeading")}</h1>
        <span className="flex items-center gap-1.5 text-muted-foreground"><LockKeyhole aria-hidden className="size-4" />{t("prefPrivate")}</span>
      </header>
      <section className="space-y-3 py-6">
        <h2 className="text-md font-semibold">{t("prefMemory")}</h2>
        {entries === null ? failure : entries.length ? (
          <>
            <ul className="list-disc space-y-2 pl-5 wrap-anywhere">
              {entries.map((text, i) => <li key={i} dir="auto">{text}</li>)}
            </ul>
            <p className="text-muted-foreground">{t("prefForget")}</p>
          </>
        ) : <p className="text-muted-foreground">{t(empty ? "prefExample" : "prefNoMemory")}</p>}
      </section>
      <section className="space-y-3 py-6">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-md font-semibold">{t("prefProfile")}</h2>
          <Link className="text-primary hover:underline" href="/account?tab=context">{t("edit")}</Link>
        </div>
        {notes === null ? failure : notes.trim()
          ? <p dir="auto" className="wrap-anywhere whitespace-pre-wrap">{notes}</p>
          : <p className="text-muted-foreground">{t("prefNoNotes")}</p>}
      </section>
    </div>
  );
}
