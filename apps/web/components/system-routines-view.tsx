"use client";

import { Activity, Workflow } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { PageLoadError } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import type { Locale } from "@/lib/locale";
import { useOrgResource } from "@/lib/org-data";
import { SYSTEM_ROUTINES, type RoutineItem, type RoutineKind } from "@/lib/proactive-updates";
import { proactiveCopy } from "./proactive-copy";

export function SystemRoutinesView({ orgId, locale }: { orgId: string; locale: Locale }) {
  const url = `/api/orgs/${orgId}/proactive-routines`;
  const copy = proactiveCopy[locale];
  const { data, error, reload } = useOrgResource<RoutineItem[]>({ key: url, load: async () => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(copy.error);
    return res.json();
  } });
  const [selected, select] = useState<RoutineKind | null>(null);
  const [saving, setSaving] = useState(false);
  if (error) return <PageLoadError message={copy.error} onRetry={() => void reload()} />;
  if (!data) return <Skeleton className="h-48 w-full" />;
  const current = data.find(row => row.kind === selected);
  const definition = (row: RoutineItem) => SYSTEM_ROUTINES.find(item => item.kind === row.kind)![locale];

  function action(row: RoutineItem) {
    if (!row.canManage) return null;
    const action = row.status === "active" ? "pause" : "resume";
    return <Button variant="outline" size="sm" disabled={saving} onClick={async () => {
      setSaving(true);
      try {
        const result = await fetch(url + "/" + row.kind, {
          method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }),
        });
        if (!result.ok) throw new Error();
        await reload();
      } catch { toast.error(copy.error); } finally { setSaving(false); }
    }}>{copy[action]}</Button>;
  }

  return (
    <section aria-label={copy.filter} className="space-y-3">
      <ul className="divide-y divide-divider-subtle rounded-xl border border-border bg-card">
        {data.map(row => {
          const def = definition(row);
          const Icon = row.kind === "heartbeat" ? Activity : Workflow;
          return <li key={row.kind} className="flex flex-wrap items-center gap-3 px-4 py-5 sm:flex-nowrap">
            <button type="button" onClick={() => select(row.kind)} aria-label={def.title}
              className="flex w-full min-w-0 cursor-pointer items-start gap-3 text-left sm:flex-1">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted"><Icon className="size-5" /></span>
              <span className="grid gap-1">
                <span className="text-sm font-medium hover:underline">{def.title}</span>
                <span className="max-w-xl text-sm text-muted-foreground">{def.description}</span>
                <span className="text-xs text-muted-foreground">{def.cadence}</span>
              </span>
            </button>
            <span className="ml-12 inline-flex items-center gap-1.5 rounded-full bg-muted px-2 py-1 text-xs sm:ml-0">
              <span className={row.status === "active" ? "size-1.5 rounded-full bg-success-dot" : "size-1.5 rounded-full bg-warning-dot"} />
              {copy[row.status]}
            </span>
            {action(row)}
          </li>;
        })}
      </ul>
      {!data[0]?.canManage && <p className="text-sm text-muted-foreground">{copy.admin}</p>}
      <Sheet open={!!current} onOpenChange={open => { if (!open) select(null); }}>
        {current && <SheetContent>
          <SheetHeader className="gap-3 px-6 pt-8">
            <SheetTitle>{definition(current).title}</SheetTitle>
            <SheetDescription>{definition(current).description}</SheetDescription>
          </SheetHeader>
          <div className="space-y-4 px-6 text-sm">
            <p>{copy[current.status]} · {definition(current).cadence} · {current.timeZone}</p>
            {([[copy.next, current.nextRunAt], [copy.last, current.lastRunAt], [copy.skipped, current.lastSkippedAt]] as const)
              .map(([label, at]) => at && <p key={label}>{label} · {new Date(at).toLocaleString(locale, { timeZone: current.timeZone })}</p>)}
            {action(current) ?? <p>{copy.admin}</p>}
          </div>
        </SheetContent>}
      </Sheet>
    </section>
  );
}
