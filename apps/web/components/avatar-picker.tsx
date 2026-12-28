"use client";

import { useRef } from "react";
import { ImageUp, Loader2 } from "lucide-react";
import { Button } from "./ui/button";
import { AVATAR_ACCEPT } from "@/lib/avatar-upload";
import { useLocale } from "@/lib/i18n";

/** The same upload and removal controls for personal and team pictures. */
export function AvatarPicker({ present, busy, testId, onPick, onRemove }: {
  present: boolean; busy: boolean; testId: string; onPick: (file: File) => void; onRemove: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const { t } = useLocale();
  return <>
    <input ref={ref} type="file" accept={AVATAR_ACCEPT} className="sr-only" tabIndex={-1} aria-hidden data-testid={testId}
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) onPick(file);
      }} />
    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => ref.current?.click()}>
      {busy ? <Loader2 className="animate-spin" /> : <ImageUp />}{t("teamAvatarUpload")}
    </Button>
    {present ? <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onRemove}>{t("teamAvatarRemove")}</Button> : null}
  </>;
}
