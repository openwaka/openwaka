"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { PageLoadError } from "@/components/page-header";
import type { Locale } from "@/lib/locale";
import { useOrgResource } from "@/lib/org-data";
import { proactiveCopy } from "./proactive-copy";

export function OutOfOfficeSetting({ orgId, admin, locale }: { orgId: string; admin: boolean; locale: Locale }) {
  const copy = proactiveCopy[locale];
  const url = `/api/orgs/${orgId}/team`;
  const [saving, setSaving] = useState(false);
  const { data, error, reload } = useOrgResource<{ coverOutOfOffice: boolean }>({ key: url, load: async () => {
    const response = await fetch(url);
    if (!response.ok) throw new Error();
    return response.json();
  } });
  if (error) return <PageLoadError message={copy.error} onRetry={() => void reload()} />;
  return <section className="flex items-start justify-between gap-5 rounded-xl border border-border bg-card p-4">
    <div className="max-w-2xl space-y-1 text-sm">
      <h2 className="font-medium">{copy.cover}</h2>
      <p className="text-muted-foreground" id="cover-description">{admin ? copy.description : copy.hint}</p>
    </div>
    <Switch aria-label={copy.cover} aria-describedby="cover-description" className="mt-1"
      checked={data?.coverOutOfOffice ?? false} disabled={!data || !admin || saving}
      onCheckedChange={async coverOutOfOffice => {
        setSaving(true);
        try {
          const res = await fetch(url, {
            method: "PATCH", body: JSON.stringify({ coverOutOfOffice }), headers: { "Content-Type": "application/json" },
          });
          if (!res.ok) throw new Error();
          await reload();
        } catch { toast.error(copy.error); } finally { setSaving(false); }
      }} />
  </section>;
}
