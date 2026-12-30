"use client";

import { Pencil } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import useSWR from "swr";

import { Markdown } from "@/components/markdown";
import { PageLoadError } from "@/components/page-header";
import { SettingsSection } from "@/components/settings-panel";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { personalContextRequest } from "@/lib/api/real-client";
import { PERSONAL_CONTEXT_LIMIT, type PersonalContext } from "@/lib/api/personal-context-types";
import { momentText } from "@/lib/dates";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";
import { cn } from "@/lib/utils";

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
    : (
      <SettingsSection title={t("accountContext")}>
        <div aria-busy="true" className="space-y-6">
          <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">{t("accountContextDescription")}</p>
          <TextSkeleton />
        </div>
      </SettingsSection>
    );
  const size = new TextEncoder().encode(draft?.instructions).length;
  async function save(draft: PersonalContext) {
    setSaving(true);
    const { status, body } = await personalContextRequest(orgId, {
      instructions: draft.instructions, revision: draft.revision,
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
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p id="context-description" className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
          {t("accountContextDescription")}
        </p>
        {!draft && data.instructions ? (
          <Button variant="outline" onClick={() => setDraft(data)}><Pencil strokeWidth={1.7} />{t("edit")}</Button>
        ) : null}
      </div>
      {draft ? (
        <div className="overflow-hidden rounded-xl border border-border bg-card focus-within:border-ring">
          <Textarea
            autoFocus
            aria-label={t("accountContext")}
            aria-describedby="context-description context-length"
            className="min-h-64 resize-none rounded-none border-0 px-5 py-4 leading-6 focus-visible:ring-0"
            placeholder={t("accountContextExample")}
            value={draft.instructions}
            disabled={saving}
            onChange={event => setDraft({ ...draft, instructions: event.target.value })}
          />
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-3">
            <span id="context-length" className={cn("text-xs tabular-nums", size > PERSONAL_CONTEXT_LIMIT ? "text-destructive" : "text-muted-foreground")}>Markdown · {(Math.ceil(size / 102.4) / 10).toLocaleString(locale)} / 16 KB</span>
            <div className="ml-auto flex gap-2">
              <Button variant="outline" disabled={saving} onClick={() => setDraft(null)}>{t("cancel")}</Button>
              <Button disabled={draft.instructions === data.instructions || size > PERSONAL_CONTEXT_LIMIT || saving} onClick={() => void save(draft)}>{t("save")}</Button>
            </div>
          </div>
        </div>
      ) : data.instructions ? (
        <>
          <div className="rounded-xl border border-border bg-card px-5 py-4">
            {/* Notes are often typed one per line, so keep single line breaks. */}
            <Markdown source={data.instructions} className="[&_p]:whitespace-pre-line [&>:first-child]:mt-0 [&>:last-child]:mb-0" />
          </div>
          {data.refinedAt ? (
            <time className="block text-xs text-muted-foreground" dateTime={data.refinedAt}>
              {t("accountContextRefined", { date: momentText(data.refinedAt, locale) })}
            </time>
          ) : null}
        </>
      ) : (
        <div className="flex flex-col items-center gap-4 rounded-xl border border-border bg-card px-5 py-12 text-center">
          <p className="max-w-md text-sm leading-relaxed text-muted-foreground">{t("accountContextEmpty")}</p>
          <Button onClick={() => setDraft(data)}>{t("accountContextAdd")}</Button>
        </div>
      )}
    </SettingsSection>
  );
}

/** A few lines of text on their way. */
export function TextSkeleton() {
  return (
    <div aria-hidden className="space-y-3 rounded-xl border border-border bg-card px-5 py-5">
      {["w-2/5", "w-4/5", "w-3/5"].map((width) => <Skeleton key={width} className={cn("h-3.5", width)} />)}
    </div>
  );
}
