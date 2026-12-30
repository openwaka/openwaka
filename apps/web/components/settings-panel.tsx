import { useId } from "react";
import { cn } from "cn";

import { Switch } from "@/components/ui/switch";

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
 * narrow screens, a `button` of its own width that stacks too, or a `switch` that stays beside the text.
 */
export function SettingRow({
  label,
  labelFor,
  hint,
  hintId,
  control = "field",
  children,
}: {
  label: string;
  labelFor?: string;
  hint?: React.ReactNode;
  hintId?: string;
  control?: "field" | "button" | "switch";
  children: React.ReactNode;
}) {
  return (
    <div className={cn("flex px-5 py-3 sm:min-h-16 sm:flex-row sm:items-center sm:gap-6", control === "switch" ? "items-center gap-4" : "flex-col gap-2.5")}>
      <div className="min-w-0 flex-1 space-y-[3px]">
        {labelFor ? (
          <label htmlFor={labelFor} className="block text-sm font-medium text-foreground">
            {label}
          </label>
        ) : (
          <span className="block text-sm font-medium text-foreground">{label}</span>
        )}
        {hint ? <div id={hintId} className="text-[13px] text-muted-foreground">{hint}</div> : null}
      </div>
      <div className={control === "field" ? "w-full min-w-0 sm:w-[300px] sm:shrink-0 md:max-lg:w-[240px]" : "shrink-0"}>{children}</div>
    </div>
  );
}

/** A setting that is on or off, with what it allows or costs under its label. */
export function SwitchRow({ label, hint, checked, disabled, onChange }: {
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange(checked: boolean): void;
}) {
  const id = useId();
  return (
    <SettingRow control="switch" label={label} labelFor={id} hint={hint} hintId={`${id}-hint`}>
      <Switch id={id} aria-describedby={`${id}-hint`} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </SettingRow>
  );
}
