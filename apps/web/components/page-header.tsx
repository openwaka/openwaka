"use client";

import { RotateCw, Search, TriangleAlert } from "lucide-react";
import { cn } from "cn";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { loadReasonKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";

/** Shared workbench header with a title and description on the left and an optional primary action on the right. */
export function PageHeader({
  title,
  description,
  actions,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    // The actions move below a title whose longest word leaves no room for them, instead of covering it.
    <div className="flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
      <div className="min-w-0 sm:grow sm:basis-[min-content]">
        <h1 className="text-[26px] leading-tight font-semibold tracking-[-0.01em] text-foreground">{title}</h1>
        {description ? <p className="mt-1.5 max-w-2xl text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

/** A page that did not load, with the reason and Retry. `error` says it the same way everywhere; `message` is for one part of a page. */
export function PageLoadError({ error, message, onRetry }: { onRetry?: () => void } & ({ error: unknown; message?: undefined } | { error?: undefined; message: React.ReactNode })) {
  const { t } = useLocale();
  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-3 rounded-xl border border-destructive/25 bg-destructive/5 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
    >
      <p className="flex min-w-0 items-start gap-2 text-foreground">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
        <span className="min-w-0 break-words">{message ?? t("pageLoadError", { reason: t(loadReasonKey(error)) })}</span>
      </p>
      {onRetry ? (
        <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={onRetry}>
          <RotateCw />
          {t("retry")}
        </Button>
      ) : null}
    </div>
  );
}

/** Shared search field for scheduled tasks, skills and connectors, with a left search icon, 38px height and 15rem width on wide screens. */
export function SearchInput({
  wrapperClassName,
  className,
  ...props
}: React.ComponentProps<typeof Input> & { wrapperClassName?: string }) {
  return (
    <div className={cn("relative w-full sm:w-60", wrapperClassName)}>
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <Input type="search" aria-label={props.placeholder} className={cn("h-[38px] pl-9 text-sm", className)} {...props} />
    </div>
  );
}
