"use client";

import Link from "next/link";
import { ArrowLeft, LockKeyhole } from "lucide-react";
import { cn } from "cn";
import { useEffect, useState } from "react";

import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useLocale } from "@/lib/i18n";

type Preferences = { disabled: true } | { disabled?: false; entries: string[] | null; notes: string | null };

export function MyPreferences({ orgId, backToSkills }: { orgId: string; backToSkills?: boolean }) {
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

  const failure = (
    <div role="alert" className="flex items-center gap-3">
      {t("prefFailed")}
      <Button size="sm" variant="outline" onClick={() => { setData(undefined); setAttempt(n => n + 1); }}>{t("retry")}</Button>
    </div>
  );

  let content = (
    <div aria-busy="true">
      {([["prefMemory", "w-4/5"], ["prefProfile", "w-3/5"]] as const).map(([title, width]) => (
        <section key={title} className="space-y-3 border-b border-border py-6 last:border-0">
          <h2 className="text-lg font-semibold">{t(title)}</h2>
          <Skeleton className={cn("h-3.5", width)} />
          <Skeleton className="h-3.5 w-2/5" />
        </section>
      ))}
    </div>
  );
  if (data?.disabled) content = <p className="py-6">{t("prefDisabled")}</p>;
  else if (data) {
    const { entries, notes } = data;
    const empty = entries?.length === 0 && notes?.trim() === "";
    content = (
      <>
        <section className="space-y-3 py-6">
          <h2 className="text-lg font-semibold">{t("prefMemory")}</h2>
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
            <h2 className="text-lg font-semibold">{t("prefProfile")}</h2>
            <Link className="text-primary hover:underline" href="/account?tab=context">{t("edit")}</Link>
          </div>
          {notes === null ? failure : notes.trim()
            ? <Markdown source={notes} className="wrap-anywhere [&_p]:whitespace-pre-line [&>:first-child]:mt-0 [&>:last-child]:mb-0" />
            : <p className="text-muted-foreground">{t("prefNoNotes")}</p>}
        </section>
      </>
    );
  }

  return (
    <div className="ph-no-capture mx-auto w-full max-w-[1040px] px-4 pt-6 pb-12 text-sm leading-relaxed sm:px-8 md:pt-12" data-ph-no-capture="">
      <div className="max-w-3xl divide-y divide-border">
        {backToSkills && <Link href="/skills" className="mb-4 inline-flex items-center gap-1 border-0 text-muted-foreground hover:text-foreground">
          <ArrowLeft aria-hidden className="size-4" />{t("skillsDetailBack")}
        </Link>}
        <header className="flex flex-col gap-2 pb-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="text-2.5xl leading-tight font-semibold tracking-[-0.02em]">{t("prefTab")}</h1>
            <span className="flex items-center gap-1.5 text-muted-foreground"><LockKeyhole aria-hidden className="size-4" />{t("prefPrivate")}</span>
          </div>
          <p className="text-muted-foreground">{t("prefLead")}</p>
        </header>
        {content}
      </div>
    </div>
  );
}
