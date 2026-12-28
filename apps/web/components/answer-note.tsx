"use client";

import * as React from "react";
import { cn } from "cn";

/**
 * What a page says once a button did its work and is gone. With `focus`, keyboard focus moves here if the button had it. Without
 * that it would start again at the top of the page.
 */
export function AnswerNote({ focus, className, children }: { focus: boolean; className?: string; children: React.ReactNode }) {
  const note = React.useRef<HTMLParagraphElement>(null);
  React.useEffect(() => {
    if (focus && document.activeElement === document.body) note.current?.focus({ preventScroll: true });
  }, [focus]);
  return <p ref={note} role="status" tabIndex={-1} className={cn("outline-hidden", className)}>{children}</p>;
}
