import { cn } from "cn";

/** A list with nothing in it: what is missing, one sentence on how it fills, and the one thing to do now. */
export function EmptyState({ title, description, action, className }: {
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div data-slot="empty-state" className={cn("flex flex-col items-center gap-1 rounded-xl border border-border bg-card px-6 py-12 text-center", className)}>
      <p className="text-sm font-medium text-foreground">{title}</p>
      {description ? <p className="max-w-md text-2sm text-balance text-muted-foreground">{description}</p> : null}
      {action ? <div className="mt-4 flex flex-wrap items-center justify-center gap-2">{action}</div> : null}
    </div>
  );
}
