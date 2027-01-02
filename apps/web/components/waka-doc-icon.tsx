import type { SVGProps } from "react";

/**
 * Waka Doc icons: a page with one line of text over the line Setall signs with (see waka-mark.tsx).
 * Both draw in currentColor.
 */

const PAGE = "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z";
const FOLD = "M14 2v4a2 2 0 0 0 2 2h4";

/** The outline Doc icon, drawn like the lucide icons beside it in navigation and lists. */
export function WakaDocLineIcon({ strokeWidth = 2, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      aria-hidden
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={strokeWidth}
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      {...props}
    >
      <path d={PAGE} />
      <path d={FOLD} />
      <path d="M8 12.5h3" />
      <path d="M8 17q4 .9 8-1.2" />
    </svg>
  );
}

/** The solid Doc icon for chat: the page in the current colour with white lines. */
export function WakaDocIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" {...props}>
      <path d="M6 1.5h8.5l6 6V20a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 20V4A2.5 2.5 0 0 1 6 1.5z" fill="currentColor" />
      <path d="M14.5 1.5l6 6h-3.8a2.2 2.2 0 0 1-2.2-2.2z" fill="#fff" fillOpacity="0.45" />
      <path d="M7.8 12.5h3.6M7.6 17.2q4.2 1 8.8-1.2" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}
