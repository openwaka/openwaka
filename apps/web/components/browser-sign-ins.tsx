"use client";

import { useState } from "react";
import { toast } from "sonner";

import { SettingsSection, settingsPanel } from "@/components/settings-panel";
import { Button } from "@/components/ui/button";
import { removeBrowserSignIn } from "@/lib/api/real-client";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";
import { orgResources, useOrgResource } from "@/lib/org-data";
import { whenLabel } from "@/lib/skills-model";

type SignIn = { id: string; site: string; lastUsedAt: string };

/** The websites the member stays signed in to in the cloud browser. Nothing when there are none. */
export function BrowserSignIns({ orgId }: { orgId: string }) {
  const { locale, t } = useLocale();
  const { data, reload } = useOrgResource(orgResources.browserSignIns(orgId));
  const [removing, setRemoving] = useState<string | null>(null);
  const signIns = (data?.signIns ?? []) as SignIn[];
  if (!signIns.length) return null;
  async function remove(id: string) {
    setRemoving(id);
    const { status, body } = await removeBrowserSignIn(orgId, id);
    // Gone already, such as from another tab, is what they wanted.
    if (status !== 200 && status !== 404) toast.error(t(errorCopyKey(body.error)));
    await reload();
    setRemoving(null);
  }
  return (
    <SettingsSection title={t("browserSignIns")}>
      <ul className={settingsPanel}>
        {signIns.map(({ id, site, lastUsedAt }) => (
          <li key={id} className="flex min-h-16 items-center gap-3 px-5 py-3">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{site}</span>
              <span className="text-[13px] text-muted-foreground">{t("browserSignInUsed", { when: whenLabel(lastUsedAt, locale) ?? "" })}</span>
            </span>
            <Button type="button" variant="outline" size="sm" aria-label={t("browserSignInRemoveSite", { site })} disabled={removing !== null} onClick={() => void remove(id)}>
              {t("browserSignInRemove")}
            </Button>
          </li>
        ))}
      </ul>
    </SettingsSection>
  );
}
