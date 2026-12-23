"use client";

import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { cn } from "cn";

import { Badge } from "./ui/badge";

export type BillingOption = {
  value: string;
  /** Primary figure, such as a monthly price ("$50") or credit pack size ("8,000"). */
  primary: string;
  /** Optional unit shown inline after the primary figure (e.g. "/mo"). */
  primarySuffix?: string;
  /** Supporting line below the primary figure (e.g. "40,000 credits" or "$99"). */
  secondary: string;
  /** Regular price shown struck through beside a discounted primary figure in the list layout. */
  regular?: string;
  /** Quiet tag identifying an option's status (e.g. "Current"). */
  badge?: string;
  disabled?: boolean;
};

/**
 * Rounded radio option grid shared by plan selection and credit top-up packs.
 * Built on Base UI RadioGroup/Radio for roving tabindex, arrow-key navigation and screen-reader semantics.
 */
export function BillingOptionGrid({
  label,
  value,
  options,
  onValueChange,
  disabled,
  align = "start",
  layout = "grid",
  className,
}: {
  label: string;
  value: string;
  options: BillingOption[];
  onValueChange: (value: string) => void;
  disabled?: boolean;
  align?: "start" | "center";
  /** `list` puts one option per row in a single panel, credits first and price at the right edge. */
  layout?: "grid" | "list";
  className?: string;
}) {
  const defaultCols = options.length <= 1 ? "grid-cols-1" : "grid-cols-2";

  return (
    <RadioGroup
      aria-label={label}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (typeof next === "string") onValueChange(next);
      }}
      className={cn(layout === "list" ? "overflow-hidden rounded-xl border border-border bg-card"
        : ["grid gap-2", defaultCols], className)}
    >
      {options.map((option) => layout === "list" ? (
        <Radio.Root
          key={option.value}
          value={option.value}
          disabled={option.disabled}
          nativeButton
          render={<button type="button" />}
          className="group flex min-h-14 w-full border-divider-subtle not-first:border-t cursor-pointer items-center gap-3 px-4 text-left text-foreground transition-colors duration-150 ease-out outline-none hover:bg-row-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring data-checked:bg-primary/5 data-disabled:pointer-events-none data-disabled:opacity-50"
        >
          <span aria-hidden className="size-4 shrink-0 rounded-full border border-input-hover bg-card group-data-checked:border-[5px] group-data-checked:border-primary" />
          <span className="min-w-0 flex-1 text-[15px] tabular-nums group-data-checked:font-medium">{option.secondary}</span>
          {/* On a phone the regular price sits under the discounted one, so long amounts never squeeze the credits. */}
          <span className="flex shrink-0 items-baseline gap-x-2 tabular-nums max-sm:flex-col-reverse max-sm:items-end">
            {option.regular ? <del className="text-[13px] leading-snug text-muted-foreground">{option.regular}</del> : null}
            <span className="text-[15px] leading-tight font-semibold">
              {option.primary}<span className="ml-0.5 text-[13px] font-normal text-muted-foreground">{option.primarySuffix}</span>
            </span>
          </span>
        </Radio.Root>
      ) : (
        <Radio.Root
          key={option.value}
          value={option.value}
          disabled={option.disabled}
          nativeButton
          render={<button type="button" />}
          className={cn(
            "group flex min-w-0 cursor-pointer flex-col justify-center rounded-lg border border-input bg-card text-foreground transition-colors duration-150 ease-out outline-none",
            "hover:border-input-hover hover:bg-muted/40",
            "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring",
            "data-checked:border-primary data-checked:bg-primary/5 data-checked:shadow-[inset_0_0_0_1px_var(--primary)] data-checked:hover:border-primary data-checked:hover:bg-primary/5",
            "data-disabled:pointer-events-none data-disabled:cursor-not-allowed data-disabled:opacity-50",
            "disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50",
            align === "center"
              ? "min-h-16 items-center gap-0.5 px-2 py-2 text-center"
              : "min-h-[64px] items-start gap-1 px-2.5 py-2.5 text-left sm:px-3",
          )}
        >
          {align === "center" ? (
            <>
              <span className="inline-flex items-baseline gap-0.5 tabular-nums">
                <span className="text-[15px] leading-tight font-semibold text-foreground">{option.primary}</span>
                {option.primarySuffix ? (
                  <span className="text-[13px] font-normal text-muted-foreground">{option.primarySuffix}</span>
                ) : null}
              </span>
              <span className="text-[13px] leading-snug text-muted-foreground tabular-nums">{option.secondary}</span>
            </>
          ) : (
            <>
              <span className="flex w-full flex-wrap items-baseline justify-between gap-x-1.5 gap-y-0.5">
                <span className="inline-flex items-baseline gap-0.5 tabular-nums">
                  <span className="text-[15px] leading-tight font-semibold text-foreground">{option.primary}</span>
                  {option.primarySuffix ? (
                    <span className="text-[13px] font-normal text-muted-foreground">{option.primarySuffix}</span>
                  ) : null}
                </span>
                {option.badge ? (
                  <Badge variant="secondary" className="h-[18px] px-1.5 text-xs font-medium text-muted-foreground">
                    {option.badge}
                  </Badge>
                ) : null}
              </span>
              <span className="text-[13px] leading-snug text-muted-foreground tabular-nums">{option.secondary}</span>
            </>
          )}
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}
