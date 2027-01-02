import type * as React from "react";
import Link from "next/link";
import { WakaMark } from "@/components/waka-mark";

/**
 * Full-page status layout shared by the root 404 and the doc reader's no-access, deleted and load-error states:
 * the Waka mark top left (optional content top right), then one centered column with an illustration, a title,
 * one line of explanation and the actions (side by side; stacked full width on a phone).
 *
 * The root 404 ships with every page, so this file stays small: no workbench dictionary, auth client or toasts.
 * Callers pass translated copy and their own actions.
 */
export function StatusPage({
  illustration,
  title,
  description,
  children,
  aside,
  headerEnd,
  footer,
}: {
  illustration: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Actions: links or buttons, primary first. */
  children?: React.ReactNode;
  /** A small line under the actions, such as a support link or an error code. */
  aside?: React.ReactNode;
  headerEnd?: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <div className="flex min-h-svh flex-col overflow-x-hidden bg-background text-foreground">
      <header className="flex min-h-[66px] items-center justify-between gap-3 p-4 sm:px-7 sm:py-5">
        <Link href="/" className="flex items-center gap-2.5 text-[15px] font-semibold">
          <WakaMark className="size-[26px]" />
          Setall
        </Link>
        {headerEnd}
      </header>
      <main className="flex flex-1 flex-col items-center px-5 pt-10 pb-10 text-center sm:justify-center sm:px-6 sm:pt-0">
        {illustration}
        <h1 className="mt-9 text-[26px] leading-tight font-semibold tracking-[-0.02em] sm:text-[32px]">{title}</h1>
        {description ? <p className="mt-3 max-w-[460px] text-[15px] leading-relaxed text-muted-foreground">{description}</p> : null}
        {children ? <div className="mt-8 flex w-full flex-col gap-3 sm:w-auto sm:flex-row sm:justify-center">{children}</div> : null}
        {aside ? <div className="mt-6 text-[13px] text-muted-foreground">{aside}</div> : null}
      </main>
      {footer ? <footer className="flex justify-center px-4 pb-7">{footer}</footer> : null}
    </div>
  );
}

/** Classes for a status page action: 44px tall, full width on a phone, sized to its label from `sm`. */
export const STATUS_ACTION_CLASS = "h-11 w-full gap-2 px-[22px] text-[15px] sm:w-auto";

/** "4, the Waka mark, 4": the root 404's illustration. The mark is the brand mark, unchanged. */
export function NotFoundIllustration() {
  const digit = "text-[112px] leading-none font-semibold tracking-[-0.04em] tabular-nums sm:text-[168px]";
  return (
    <div role="img" aria-label="404" className="flex h-[140px] items-center gap-3 sm:h-[200px] sm:gap-[18px]">
      <span aria-hidden className={digit}>
        4
      </span>
      <WakaMark cut="standard" aria-hidden className="size-[100px] sm:size-[150px]" />
      <span aria-hidden className={digit}>
        4
      </span>
    </div>
  );
}

/**
 * A tilted doc card with a round badge on its lower right: the doc reader's illustration. `tone` "primary" fills the
 * badge blue (no access); "muted" draws a grey badge and a dashed card (load error, deleted).
 */
export function DocStatusIllustration({ badge, tone }: { badge: React.ReactNode; tone: "primary" | "muted" }) {
  const muted = tone === "muted";
  return (
    <div aria-hidden className="relative h-[200px] w-[220px]">
      <div className={`absolute top-0 left-[30px] h-[200px] w-[160px] -rotate-[4deg] rounded-xl border bg-card px-[18px] pt-[22px] ${muted ? "border-dashed border-input" : "border-border"}`}>
        <div className="h-3 w-[90px] rounded-xs bg-border" />
        <div className="mt-[18px] h-2 rounded-xs bg-muted" />
        <div className="mt-2.5 h-2 rounded-xs bg-muted" />
        <div className="mt-2.5 h-2 w-20 rounded-xs bg-muted" />
        <div className="mt-[22px] h-[46px] rounded-md bg-muted" />
      </div>
      <span
        className={`absolute right-0 bottom-3 flex size-16 items-center justify-center rounded-full border-4 border-background [&_svg]:size-[26px] [&_svg]:stroke-2 ${muted ? "bg-muted text-muted-foreground" : "bg-primary text-primary-foreground"}`}
      >
        {badge}
      </span>
    </div>
  );
}
