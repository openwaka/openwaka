import type { SVGProps } from "react";

/**
 * The Waka mark has one open eye and one winking eye on a brand-blue circle, suggesting "Got it, I'll handle it."
 * Its 64-unit geometry matches app/icon.svg. Only the large landing mark uses blink: the open eye blinks every few
 * seconds via .waka-blink in globals.css and respects reduced motion.
 */
export function WakaMark({ blink = false, ...props }: SVGProps<SVGSVGElement> & { blink?: boolean }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" {...props} role="img" aria-label="Setall">
      <circle cx="32" cy="32" r="32" fill="#1029D6" />
      <circle className={blink ? "waka-blink" : undefined} cx="23" cy="32" r="6.5" fill="#FFFFFF" />
      <path d="M35 33.5 Q41.5 25.5 48 33.5" fill="none" stroke="#FFFFFF" strokeWidth="5.5" strokeLinecap="round" />
    </svg>
  );
}
