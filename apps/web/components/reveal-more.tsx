"use client";

import * as React from "react";

/** Asks for more of a list while its place, just past the last row, is within a screen of the viewport. */
export function RevealMore({ onReveal }: { onReveal: () => void }) {
  const ref = React.useRef<HTMLDivElement | null>(null);
  const reveal = React.useEffectEvent(onReveal);
  React.useEffect(() => {
    if (!ref.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) reveal();
    }, { rootMargin: "100% 0px" });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return <div ref={ref} aria-hidden />;
}
