"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronRight, RotateCw, Search, TriangleAlert, X } from "lucide-react";
import { cn } from "cn";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { loadReasonKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";

/**
 * Shared workbench header with a title and description on the left and an optional primary action on the right.
 * Where the bar of a phone has the title (`data-titled` in shell.tsx), a header with nothing else takes no room and tabs move to the left.
 */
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
    <div className={cn("flex flex-wrap items-start justify-between gap-x-4 gap-y-3", !description && !actions && "max-md:in-data-titled:sr-only")}>
      <div className={cn("min-w-0 grow basis-[min-content]", description ? "max-sm:basis-full" : "max-md:in-data-titled:sr-only")}>
        <h1 className="text-2.5xl leading-9 font-semibold tracking-[-0.01em] text-foreground">{title}</h1>
        {description ? <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="ml-auto flex flex-wrap items-center gap-2 max-md:in-data-titled:has-[[role=tablist]]:ml-0">{actions}</div> : null}
    </div>
  );
}

/** The way back to the page above, then where this is. Every page under another one begins with it. */
export function Breadcrumb({ items, current }: { items: { href: string; label: string }[]; current?: string | null }) {
  const { t } = useLocale();
  return (
    <nav aria-label={t("skillsBreadcrumb")} className="flex min-w-0 items-center gap-1 text-2sm text-muted-foreground">
      {items.map((item, index) => (
        <React.Fragment key={item.href}>
          {index > 0 ? <ChevronRight aria-hidden strokeWidth={1.7} className="size-3.5 shrink-0" /> : null}
          <Link href={item.href} className={cn("rounded-xs hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid", index === 0 ? "shrink-0" : "truncate")}>
            {item.label}
          </Link>
        </React.Fragment>
      ))}
      {current ? <>
        <ChevronRight aria-hidden strokeWidth={1.7} className="size-3.5 shrink-0" />
        <span aria-current="page" title={current} className="truncate text-foreground">{current}</span>
      </> : null}
    </nav>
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

/** Shared search field, at the left above a list. With text in it, a grey button and Escape clear it. A public page, which has no `LocaleProvider`, names the button with `clearLabel`. */
export function SearchInput({
  wrapperClassName,
  className,
  clearLabel,
  value,
  onKeyDown,
  ...props
}: Omit<React.ComponentProps<typeof Input>, "ref"> & { wrapperClassName?: string; clearLabel?: string }) {
  const field = React.useRef<HTMLInputElement>(null);
  const filled = typeof value === "string" && value.length > 0;
  /** Empties the field as typing would, so that `onChange` hears of it. */
  const clear = () => {
    const input = field.current;
    if (!input) return;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
  };
  return (
    <div className={cn("relative w-full sm:w-60", wrapperClassName)}>
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <Input type="search" aria-label={props.placeholder} ref={field} value={value}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.key === "Escape" && filled && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); clear(); }
        }}
        className={cn("pl-9 text-sm text-ellipsis [&::-webkit-search-cancel-button]:hidden", filled && "pr-9", className)} {...props} />
      {!filled ? null : clearLabel ? <ClearButton label={clearLabel} onClick={clear} /> : <LocalClearButton onClick={clear} />}
    </div>
  );
}

function LocalClearButton({ onClick }: { onClick: () => void }) {
  return <ClearButton label={useLocale().t("clear")} onClick={onClick} />;
}

function ClearButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} onClick={onClick}
      className="absolute top-1/2 right-1 grid size-7 -translate-y-1/2 place-items-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid">
      <X aria-hidden className="size-4" />
    </button>
  );
}
