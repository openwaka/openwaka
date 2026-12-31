import { useId } from "react";
import { Check, Loader2 } from "lucide-react";
import { cn } from "cn";

import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { SettingSave } from "@/hooks/use-setting-saves";
import { useLocale } from "@/lib/i18n";

/** Settings panel with a white background, a 1px border and row dividers. */
export const settingsPanel = "divide-y divide-border overflow-hidden rounded-xl border border-border bg-card";

/** Settings section with a heading, optional grey text under it and actions beside it, and a panel. A link can lead to its `id`. */
export function SettingsSection({ id, title, hint, actions, children }: {
  id?: string;
  title: string;
  hint?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  const headingId = useId();
  return (
    <section id={id} aria-labelledby={headingId} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 space-y-1">
          <h2 id={headingId} className="text-base font-semibold text-foreground">
            {title}
          </h2>
          {hint ? <div className="space-y-1 text-2sm text-muted-foreground">{hint}</div> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

/**
 * Place the label and optional muted description on the left and the control on the right: a 300px field that stacks on
 * narrow screens, a `button` of its own width that stacks too, or a `switch` that stays beside the text. A setting that
 * saves by itself says so beside its label, and says under the control when it was not saved.
 */
export function SettingRow({
  label,
  labelFor,
  hint,
  hintId,
  control = "field",
  save,
  children,
}: {
  label: string;
  labelFor?: string;
  hint?: React.ReactNode;
  hintId?: string;
  control?: "field" | "button" | "switch";
  save?: { state: SettingSave | undefined; id?: string };
  children: React.ReactNode;
}) {
  return (
    <div className={cn("flex px-5 py-3 sm:min-h-16 sm:flex-row sm:items-center sm:gap-6", control === "switch" ? "items-center gap-4" : "flex-col gap-2.5")}>
      <div className="min-w-0 flex-1 space-y-[3px]">
        <div className="flex items-center gap-2">
          {labelFor ? (
            <label htmlFor={labelFor} className="block text-sm font-medium text-foreground">
              {label}
            </label>
          ) : (
            <span className="block text-sm font-medium text-foreground">{label}</span>
          )}
          {save ? <SaveStatus state={save.state} /> : null}
        </div>
        {hint ? <div id={hintId} className="text-[13px] text-muted-foreground">{hint}</div> : null}
        {save && control === "switch" ? <SaveFailure state={save.state} /> : null}
      </div>
      <div className={control === "field" ? "w-full min-w-0 sm:w-[300px] sm:shrink-0 md:max-lg:w-[240px]" : "shrink-0"}>
        {children}
        {save && control !== "switch" ? <SaveFailure state={save.state} id={save.id} /> : null}
      </div>
    </div>
  );
}

/** "Saved", for a moment, or a spinner while it is on its way. */
export function SaveStatus({ state }: { state: SettingSave | undefined }) {
  const { t } = useLocale();
  return (
    <span role="status" className="inline-flex min-h-4 items-center gap-1 text-xs text-muted-foreground">
      {state?.status === "saving" ? <Loader2 role="img" aria-label={t("settingSaving")} className="size-3 animate-spin" /> : null}
      {state?.status === "saved" ? <><Check aria-hidden className="size-3 text-success" />{t("settingSaved")}</> : null}
    </span>
  );
}

export function SaveFailure({ state, id }: { state: SettingSave | undefined; id?: string }) {
  const { t } = useLocale();
  if (state?.status !== "failed") return null;
  return (
    <p id={id} role="alert" className="mt-1.5 text-2sm text-destructive">
      {state.retry ? t("settingNotSaved", { reason: state.reason }) : state.reason}
      {state.retry ? <> <Button type="button" variant="link" size="xs" className="h-auto px-0 text-2sm text-destructive underline" onClick={state.retry}>{t("retry")}</Button></> : null}
    </p>
  );
}

/** A setting that is on or off, with what it allows or costs under its label. */
export function SwitchRow({ label, hint, checked, disabled, save, onChange }: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled: boolean;
  save?: SettingSave;
  onChange(checked: boolean): void;
}) {
  const id = useId();
  return (
    <SettingRow control="switch" label={label} labelFor={id} hint={hint} hintId={hint && `${id}-hint`} save={{ state: save }}>
      <Switch id={id} aria-describedby={hint && `${id}-hint`} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </SettingRow>
  );
}
