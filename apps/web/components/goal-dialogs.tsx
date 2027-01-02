"use client";

import * as React from "react";
import { Plus } from "lucide-react";
import { cn } from "cn";

import { TeammatePicker } from "@/components/connector-access";
import { PersonAvatar } from "@/components/person-avatar";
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
import { typedCap } from "@waka/protocol/goal-plan";
import type { GoalSharePreview, GoalSummary } from "@/lib/goals";
import { useLocale } from "@/lib/i18n";

function Confirm({ open, title, text, confirm, danger = false, onClose, onConfirm }: {
  open: boolean; title: string; text: React.ReactNode; confirm: string; danger?: boolean; onClose: () => void; onConfirm: () => void;
}) {
  const { t } = useLocale();
  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <AlertDialogContent className={cn("gap-4 p-6 data-[size=default]:sm:max-w-[420px]", typeof text !== "string" && "max-h-[90dvh] overflow-y-auto")}>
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
export function GoalShareDialog({ ended, onShare, protectedHistory, ...props }: { protectedHistory?: boolean; open: boolean; ended: boolean; onClose: () => void; onShare: () => void }) {
  const { t } = useLocale();
  return <Confirm {...props} title={t("goalsShareTitle")} text={t(protectedHistory ? "goalsShareBoundary" : ended ? "goalsShareDescEnded" : "goalsShareDesc")} confirm={t(protectedHistory ? "save" : "goalsShareConfirm")} onConfirm={onShare} />;
}

export function GoalRestartDialog({ preview, onClose, onConfirm }: {
  preview: GoalSharePreview; onClose: () => void; onConfirm: () => void;
}) {
  const { t } = useLocale();
  const { messages, fileCount, filenames } = preview;
  return <Confirm open title={t("goalsRestartShare")} confirm={t("goalsRestartConfirm")} onClose={onClose} onConfirm={onConfirm}
    text={<>
      {t("goalsRestartImpact", { messages, files: fileCount })}
      {filenames.length > 0 && <span className="mt-2 block text-foreground [overflow-wrap:anywhere]">
        {filenames.map((name, index) => <bdi className="block" key={index}>{name}</bdi>)}
        {fileCount > filenames.length && "…"}
      </span>}
      <span className="mt-3 block">{t("goalsRestartWarning")}</span>
    </>} />;
}

type People = NonNullable<GoalSummary["people"]>;

/** Asks once, by name, before anyone loses the conversation, or only the right to write while the whole team still reads it. */
export function GoalPeopleRemoveDialog({ people, stays, onRemove, ...props }: { open: boolean; people: People; stays: boolean; onClose: () => void; onRemove: () => void }) {
  const { t, locale } = useLocale();
  const names = new Intl.ListFormat(locale).format(people.map(({ name }) => name));
  return <Confirm {...props} title={t("goalsPeopleRemoveTitle")} text={t(stays ? "goalsPeopleRemoveTeamDesc" : "goalsPeopleRemoveDesc", { names })} confirm={t("goalsPeopleRemoveConfirm")} onConfirm={onRemove} />;
}

/** Who can open the conversation, besides the owner. */
export function GoalPeopleDialog({ open, onClose, ...props }: {
  open: boolean; people: People; ended: boolean; protectedHistory?: boolean; busy: boolean; onClose: () => void; onSave: (memberIds: string[]) => Promise<string | null>;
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

function PeopleForm({ people, ended, protectedHistory, busy, onClose, onSave }: { people: People; ended: boolean; protectedHistory?: boolean; busy: boolean; onClose: () => void; onSave: (memberIds: string[]) => Promise<string | null> }) {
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
      <TeammatePicker organizationId={orgId} saved={saved} selected={selected} disabled={busy} max={MAX_PEOPLE} hint={protectedHistory ? "goalsShareBoundary" : ended ? "goalsPeopleNoteEnded" : "goalsPeopleNote"} autoFocus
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

/** Who takes the goal over, out of the people who already read everything in it. */
export function GoalHandoverDialog({ open, onClose, ...props }: {
  open: boolean; people: People; busy: boolean; onClose: () => void; onAdd: () => void; onOffer: (memberId: string) => Promise<string | null>;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-[420px]">
        <HandoverForm {...props} onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}

function HandoverForm({ people, busy, onClose, onAdd, onOffer }: { people: People; busy: boolean; onClose: () => void; onAdd: () => void; onOffer: (memberId: string) => Promise<string | null> }) {
  const { t } = useLocale();
  const [chosen, setChosen] = React.useState(people.length === 1 ? people[0]!.memberId : null);
  const [error, setError] = React.useState<string | null>(null);
  const name = React.useId();
  const offer = async (memberId: string) => {
    const code = await onOffer(memberId);
    if (code) setError(t(errorCopyKey(code)));
  };
  return (
    <form
      className="grid min-w-0 gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && chosen) void offer(chosen);
      }}
    >
      <DialogHeader className="pr-8">
        <DialogTitle>{t("goalsHandoverTitle")}</DialogTitle>
        <DialogDescription>{t("goalsHandoverDesc")}</DialogDescription>
      </DialogHeader>
      <div className="grid min-w-0 justify-items-start gap-2">
        {people.length ? (
          <fieldset disabled={busy} className="max-h-[286px] w-full min-w-0 divide-y divide-border overflow-y-auto rounded-xl border border-border bg-card">
            <legend className="sr-only">{t("goalsHandoverTitle")}</legend>
            {people.map((person) => (
              <label key={person.memberId} className="relative flex min-h-12 items-center gap-3 px-4 py-2 text-sm transition-colors hover:bg-accent/50 has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-ring">
                <input type="radio" name={name} checked={chosen === person.memberId} onChange={() => setChosen(person.memberId)}
                  className="size-3 shrink-0 appearance-none rounded-full border-2 border-input-hover outline-none checked:border-4 checked:border-foreground" />
                <PersonAvatar id={person.name} personId={person.memberId} label={person.name} className="size-7 text-xs" />
                <span className="min-w-0 break-words">{person.name}</span>
              </label>
            ))}
          </fieldset>
        ) : null}
        <Button type="button" variant="ghost" size="sm" className="-ml-2 text-muted-foreground hover:text-foreground" disabled={busy} onClick={onAdd}>
          <Plus aria-hidden />{t("goalsHandoverAdd")}
        </Button>
      </div>
      {error ? <p role="alert" className="text-2sm text-destructive">{error}</p> : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>{t("cancel")}</Button>
        <Button type="submit" disabled={busy || !chosen} focusableWhenDisabled={busy}>{t("goalsHandover")}</Button>
      </DialogFooter>
    </form>
  );
}

export function GoalCapDialog({ open, onClose, ...props }: {
  open: boolean; credits: { used: number; cap: number }; note?: React.ReactNode; busy: boolean; onClose: () => void; onSave: (credits: number) => Promise<string | null>;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent>
        <CapForm {...props} onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}

/** The dialog mounts it on each opening, so it starts from the saved cap. */
function CapForm({ credits: { used, cap }, note, busy, onClose, onSave }: {
  credits: { used: number; cap: number }; note?: React.ReactNode; busy: boolean; onClose: () => void; onSave: (credits: number) => Promise<string | null>;
}) {
  const { t } = useLocale();
  const save = async (next: number) => {
    const code = await onSave(next);
    if (!code) onClose();
    return code;
  };
  return (
    <GoalCapForm used={used} start={cap} busy={busy} onSave={save} className="grid gap-4">
      {(field, error) => (
        <>
          <DialogHeader>
            <DialogTitle>{t("goalsCap")}</DialogTitle>
            <DialogDescription>{t("goalsCapDesc")}</DialogDescription>
          </DialogHeader>
          <div>{field}{error}</div>
          {note}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>{t("cancel")}</Button>
            <Button type="submit" disabled={busy} focusableWhenDisabled>{t("save")}</Button>
          </DialogFooter>
        </>
      )}
    </GoalCapForm>
  );
}

/** Asks for a new cap: whole credits above what is used. Where it stands lays out its field and error. */
export function GoalCapForm({ used, start, busy, onSave, className, fieldClassName, children }: {
  used: number; start: number; busy: boolean; onSave: (credits: number) => Promise<string | null>;
  className?: string; fieldClassName?: string; children: (field: React.ReactNode, error: React.ReactNode) => React.ReactNode;
}) {
  const { t } = useLocale();
  const format = useCredits();
  const [value, setValue] = React.useState(() => format(start));
  const [error, setError] = React.useState<string | null>(null);
  const id = React.useId();
  const save = async (form: HTMLFormElement) => {
    const next = typedCap(value) ?? 0;
    const code = next > used ? await onSave(next) : null;
    if (next > used && !code) return;
    setError(code ? t(errorCopyKey(code)) : t("goalsCapInvalid", { used: format(used) }));
    form.querySelector("input")?.focus();
  };
  return (
    <form
      noValidate
      className={className}
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) void save(event.currentTarget);
      }}
    >
      {children(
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
          className={cn("tabular-nums", fieldClassName)}
        />,
        error ? <p id={id} role="alert" className="mt-2 text-2sm text-destructive">{error}</p> : null,
      )}
    </form>
  );
}
