import { Check } from "lucide-react";
import { cn } from "cn";

/** The one way on from a start page. */
export const ctaClass = "h-14 w-full rounded-2xl text-lg font-semibold";

/** The second way on, when there are two good ones. */
export const paleCtaClass = "flex h-14 w-full cursor-pointer items-center justify-center rounded-2xl bg-primary/10 text-lg font-semibold text-primary transition-colors hover:bg-primary/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** A quieter way on, such as leaving a step out. */
export const plainCtaClass = "flex min-h-12 w-full cursor-pointer items-center justify-center text-md font-medium text-primary hover:underline focus-visible:rounded-md focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-50";

export const cardClass = "overflow-hidden rounded-xl border border-border bg-card";

/** One screen of the first steps after an ad. Made for a phone, with the way on at the bottom. */
export function StartPage({ live, top, done, title, about, foot, children, className }: {
  /** The screen changes by itself, so screen readers say what is new. */
  live?: boolean;
  /** Stands above everything, such as a way back. */
  top?: React.ReactNode;
  /** What was just done, above the title. */
  done?: string;
  /** Left out when the content brings a heading of its own. */
  title?: string;
  about?: string;
  foot: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className="mx-auto flex min-h-svh w-full max-w-[480px] flex-col bg-background text-foreground">
      <main aria-live={live ? "polite" : undefined} className={cn("flex-1 px-5 pt-8 pb-6", className)}>
        {top}
        {done ? <p role="status" className="mb-2 flex items-center gap-2 text-md font-semibold text-success"><Check aria-hidden className="size-5" strokeWidth={2.5} />{done}</p> : null}
        {title ? <h1 className="text-2.5xl font-semibold tracking-tight text-balance">{title}</h1> : null}
        {about ? <p className="mt-1 text-md text-muted-foreground">{about}</p> : null}
        {children}
      </main>
      <footer className="sticky bottom-0 bg-background px-5 pt-3 pb-4">{foot}</footer>
    </div>
  );
}
