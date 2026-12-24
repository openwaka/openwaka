"use client";

import * as React from "react";

import { useCredits } from "@/components/starter-reward";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { errorCopyKey } from "@/lib/error-copy";
import { typedCap } from "@/lib/goal-plan";
import { useLocale } from "@/lib/i18n";

function Confirm({ open, title, text, confirm, danger = false, onClose, onConfirm }: {
  open: boolean; title: string; text: string; confirm: string; danger?: boolean; onClose: () => void; onConfirm: () => void;
}) {
  const { t } = useLocale();
  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <AlertDialogContent className="gap-4 p-6 data-[size=default]:sm:max-w-[420px]">
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-sm leading-normal">{text}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm} className={danger ? "bg-destructive text-destructive-foreground hover:bg-destructive/90" : undefined}>{confirm}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function GoalStopDialog({ title, onStop, ...props }: { open: boolean; title: string; onClose: () => void; onStop: () => void }) {
  const { t } = useLocale();
  return <Confirm {...props} danger title={t("goalsStopTitle", { title })} text={t("goalsStopDesc")} confirm={t("goalsStopConfirm")} onConfirm={onStop} />;
}

/** Says everything the team can read before they can read it. */
export function GoalShareDialog({ onShare, ...props }: { open: boolean; onClose: () => void; onShare: () => void }) {
  const { t } = useLocale();
  return <Confirm {...props} title={t("goalsShareTitle")} text={t("goalsShareDesc")} confirm={t("goalsShareConfirm")} onConfirm={onShare} />;
}

export function GoalCapDialog({ open, onClose, ...props }: {
  open: boolean; credits: { used: number; cap: number }; busy: boolean; onClose: () => void; onSave: (credits: number) => Promise<string | null>;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent>
        <CapForm {...props} onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}

/** Whole credits above what is used. The dialog mounts it on each opening, so it starts from the saved cap. */
function CapForm({ credits: { used, cap }, busy, onClose, onSave }: {
  credits: { used: number; cap: number }; busy: boolean; onClose: () => void; onSave: (credits: number) => Promise<string | null>;
}) {
  const { t } = useLocale();
  const format = useCredits();
  const [value, setValue] = React.useState(() => format(cap));
  const [error, setError] = React.useState<string | null>(null);
  const id = React.useId();
  const save = async () => {
    const next = typedCap(value) ?? 0;
    if (next <= used) return setError(t("goalsCapInvalid", { used: format(used) }));
    const code = await onSave(next);
    if (code) setError(t(errorCopyKey(code)));
    else onClose();
  };
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) void save();
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("goalsCap")}</DialogTitle>
        <DialogDescription>{t("goalsCapDesc")}</DialogDescription>
      </DialogHeader>
      <div className="space-y-2">
        <Input
          aria-label={t("goalsCap")}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? id : undefined}
          inputMode="numeric"
          autoComplete="off"
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setError(null);
          }}
          className="tabular-nums"
        />
        {error ? <p id={id} role="alert" className="text-2sm text-destructive">{error}</p> : null}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>{t("cancel")}</Button>
        <Button type="submit" disabled={busy} focusableWhenDisabled>{t("save")}</Button>
      </DialogFooter>
    </form>
  );
}
