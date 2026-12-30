"use client";

import { useState } from "react";
import { toast } from "sonner";

import { SettingsSection, settingsPanel } from "@/components/settings-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { SignedInDevice } from "@/lib/api/devices";
import { signOutDevices } from "@/lib/api/real-client";
import { deviceName } from "@/lib/device-name";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";
import { orgResources, useOrgResource } from "@/lib/org-data";
import { whenLabel } from "@/lib/skills-model";

const DAY_MS = 24 * 60 * 60_000;

/** Where the person is signed in. The device in use signs out with the page's own Sign out. */
export function SignedInDevices() {
  const { locale, t } = useLocale();
  const { data, error, reload } = useOrgResource(orgResources.devices);
  const [busy, setBusy] = useState(false);
  const [openedAt] = useState(() => Date.now());
  const devices = data?.devices as SignedInDevice[] | undefined;
  const words = { waka: t("deviceWakaApp"), unknown: t("deviceUnknown"), on: (app: string, system: string) => t("deviceName", { app, system }) };
  /** One device, or all others without an id. */
  async function signOut(id?: string) {
    setBusy(true);
    const { status, body } = await signOutDevices(id);
    // Signed out already, such as from another tab, is what they wanted.
    if (status !== 200 && status !== 404) toast.error(t(errorCopyKey(body.error)));
    await reload();
    setBusy(false);
  }
  // A session's time is written at most once a day, so it cannot name the hour of the last use.
  const lastActive = (at: string) => openedAt - Date.parse(at) < DAY_MS ? t("deviceActiveDay")
    : t("deviceActiveAround", { date: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(new Date(at)) });
  return (
    <SettingsSection
      title={t("devices")}
      actions={devices?.some(({ current }) => !current) ? (
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void signOut()}>{t("deviceSignOutOthers")}</Button>
      ) : null}
    >
      <ul className={settingsPanel} aria-busy={!devices && !error}>
        {devices?.map(({ id, current, signedInAt, activeAt, ...kind }) => {
          const name = deviceName(kind, words);
          return (
            <li key={id} className="flex min-h-16 items-center gap-3 px-5 py-3">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{name}</span>
                <span id={`device-${id}`} className="text-2sm text-muted-foreground">
                  {t("deviceSignedIn", { when: whenLabel(signedInAt, locale) ?? "" })}
                  {current ? null : <><span className="max-sm:hidden"> · </span><span className="max-sm:block">{lastActive(activeAt)}</span></>}
                </span>
              </span>
              {current ? (
                <Badge variant="secondary">{t("deviceThis")}</Badge>
              ) : (
                <Button type="button" variant="outline" size="sm" aria-label={t("deviceSignOut", { device: name })} aria-describedby={`device-${id}`} disabled={busy} onClick={() => void signOut(id)}>
                  {t("accountSignOut")}
                </Button>
              )}
            </li>
          );
        })}
        {devices ? null : (
          <li className="flex min-h-16 items-center gap-2 px-5 py-3">
            {error ? (
              <span role="alert" className="text-2sm text-destructive">
                {t("errorGeneric")} <Button type="button" variant="link" size="xs" onClick={() => void reload()}>{t("loginRetry")}</Button>
              </span>
            ) : <Skeleton className="h-3.5 w-40" />}
          </li>
        )}
      </ul>
    </SettingsSection>
  );
}
