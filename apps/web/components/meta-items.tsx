import * as React from "react";
import { cn } from "cn";

/** Short facts side by side with a dot between two of them. One that starts a new line has no dot: it lies outside the box and is cut off. One that renders nothing leaves no gap. */
export function MetaItems({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span className={cn("block min-w-0 overflow-x-clip", className)}>
      <span className="-ml-4 flex flex-wrap items-center gap-y-1">
        {React.Children.toArray(children).map((item, index) => (
          <span key={index} className="relative inline-flex max-w-full min-w-0 items-center gap-1.5 pl-4 empty:hidden before:absolute before:left-1.5 before:text-input-hover before:content-['·'_/_'']">
            {item}
          </span>
        ))}
      </span>
    </span>
  );
}
