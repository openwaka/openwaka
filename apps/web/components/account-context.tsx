"use client";

import { useState } from "react";
import { toast } from "sonner";
import useSWR from "swr";

import { PageLoadError } from "@/components/page-header";
import { SettingsSection } from "@/components/settings-panel";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { personalContextRequest } from "@/lib/api/real-client";
import { CONTEXT_LIMIT, type PersonalContext } from "@/lib/api/personal-context-types";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";

export function AccountContext({ orgId, userId }: { orgId: string; userId: string }) {
  const { locale, t } = useLocale();
  const { data, error, mutate } = useSWR(["personal-context", orgId, userId], async () => {
    const result = await personalContextRequest(orgId);
    if (result.status !== 200) throw new Error(String(result.body.error));
    return result.body as PersonalContext;
  });
  // Keep the original revision with the draft even when a chat update revalidates the page.
  const [draft, setDraft] = useState<PersonalContext | null>(null);
  const [saving, setSaving] = useState(false);
  if (!data) return error
    ? <PageLoadError message={t(errorCopyKey(error))} onRetry={() => void mutate()} />
    : <Skeleton className="h-64 w-full" />;
  const current = draft ?? data;
  const dirty = current.instructions !== data.instructions;
  async function save() {
    setSaving(true);
    const { status, body } = await personalContextRequest(orgId, {
      instructions: current.instructions, revision: current.revision,
    });
    setSaving(false);
    if (status !== 200) {
      if (status === 409) void mutate();
      toast.error(t(status === 409 ? "errorConflict" : status === 413 ? "accountContextFull" : errorCopyKey(body.error)));
      return;
    }
    await mutate(body as PersonalContext, false);
    setDraft(null);
    toast.success(t("accountContextSaved"));
  }
  return (
    <SettingsSection title={t("accountContext")}>
      <p id="context-description" className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
        {t("accountContextDescription")}
      </p>
      <Textarea
        aria-label={t("accountContext")}
        aria-describedby="context-description context-length"
        className="min-h-64 px-4 py-3 leading-relaxed"
        placeholder={t("accountContextExample")}
        value={current.instructions}
        maxLength={CONTEXT_LIMIT}
        disabled={saving}
        onChange={event => setDraft({ ...current, instructions: event.target.value })}
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span id="context-length" className="tabular-nums">Markdown · {current.instructions.length} / {CONTEXT_LIMIT}</span>
          {data.refinedAt ? (
            <time dateTime={data.refinedAt}>
              {t("accountContextRefined", { date: new Date(data.refinedAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }) })}
            </time>
          ) : null}
        </div>
        <div className="ml-auto flex gap-2">
          <Button variant="outline" disabled={!dirty || saving} onClick={() => setDraft(null)}>{t("accountContextReset")}</Button>
          <Button disabled={!dirty || saving} onClick={() => void save()}>{t("save")}</Button>
        </div>
      </div>
    </SettingsSection>
  );
}
