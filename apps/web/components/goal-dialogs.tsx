"use client";

import * as React from "react";

import { TeammatePicker } from "@/components/connector-access";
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
import { useWorkbenchOrg } from "@/components/workbench-state";
import { errorCopyKey } from "@/lib/error-copy";
import { typedCap } from "@/lib/goal-plan";
import type { GoalSummary } from "@/lib/goals";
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

type People = NonNullable<GoalSummary["people"]>;

/** Asks once, by name, before anyone loses the conversation. */
export function GoalPeopleRemoveDialog({ people, onRemove, ...props }: { open: boolean; people: People; onClose: () => void; onRemove: () => void }) {
  const { t, locale } = useLocale();
  const names = new Intl.ListFormat(locale).format(people.map(({ name }) => name));
  return <Confirm {...props} title={t("goalsPeopleRemoveTitle")} text={t("goalsPeopleRemoveDesc", { names })} confirm={t("goalsPeopleRemoveConfirm")} onConfirm={onRemove} />;
}

/** Who can open the conversation, besides the owner. */
export function GoalPeopleDialog({ open, onClose, ...props }: {
  open: boolean; people: People; busy: boolean; onClose: () => void; onSave: (memberIds: string[]) => Promise<string | null>;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-[480px]">
        <PeopleForm {...props} onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}

/** The API accepts at most this many people for one goal. */
const MAX_PEOPLE = 20;

function PeopleForm({ people, busy, onClose, onSave }: { people: People; busy: boolean; onClose: () => void; onSave: (memberIds: string[]) => Promise<string | null> }) {
  const { t } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const [saved] = React.useState(() => people.map(({ memberId }) => memberId));
  const [selected, setSelected] = React.useState(saved);
  const [error, setError] = React.useState<string | null>(null);
  const changed = selected.length !== saved.length || selected.some((id) => !saved.includes(id));
  const save = async () => {
    const code = await onSave(selected);
    if (code) setError(t(errorCopyKey(code)));
  };
  return (
    <form
      className="grid min-w-0 gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && changed) void save();
      }}
    >
      <DialogHeader className="pr-8">
        <DialogTitle>{t("goalsPeopleTitle")}</DialogTitle>
      </DialogHeader>
      <TeammatePicker organizationId={orgId} saved={saved} selected={selected} disabled={busy} max={MAX_PEOPLE} hint="goalsPeopleNote" autoFocus
        onChange={(memberIds) => {
          setSelected(memberIds);
          setError(null);
        }} />
      {error ? <p role="alert" className="text-2sm text-destructive">{error}</p> : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>{t("cancel")}</Button>
        <Button type="submit" disabled={busy || !changed} focusableWhenDisabled={busy}>{t(saved.length ? "save" : "goalsPeopleShare")}</Button>
      </DialogFooter>
    </form>
  );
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
