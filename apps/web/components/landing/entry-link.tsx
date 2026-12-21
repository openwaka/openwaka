"use client";

import { trackProductEvent } from "@/lib/analytics/product-client";

import type { PlaybookCategory } from "@/lib/skill-categories";
import Link from "next/link";
import { ArrowRight, CalendarDays } from "lucide-react";
import { PRIMARY_BUTTON } from "@/components/landing/palette";
import { useSignedIn } from "@/components/landing/use-signed-in";
import { CONSOLE_HOME, loginHref } from "@/lib/auth/post-auth-destination";
import { captureEntryClick, type EntryPlacement } from "@/lib/analytics/client";

export function DemoBookingLink({ href, label, placement }: { href: string; label: string; placement: "hero" | "after_plans" }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={`demo-booking h-[52px] px-5 text-base ${PRIMARY_BUTTON}`}
      onClick={() => trackProductEvent("waka_demo_booking_clicked", { placement })}>
      <CalendarDays aria-hidden size={18} />
      {label}
    </a>
  );
}

/**
 * The landing page entry sends visitors to sign-in and signed-in users to the console.
 * When `target` points to a specific workbench route (such as a prefilled `/chat?prompt=...`),
 * logged-out visitors go through `/login?next=...` so the target survives sign-in.
 */
export function EntryLink({
  className,
  style,
  placement,
  playbookCategory,
  start,
  openConsole,
  target = CONSOLE_HOME,
  arrow = true,
  children,
}: {
  className: string;
  style?: React.CSSProperties;
  placement: EntryPlacement;
  playbookCategory?: PlaybookCategory;
  start?: string;
  openConsole?: string;
  target?: string;
  arrow?: boolean;
  children?: React.ReactNode;
}) {
  const signedIn = useSignedIn();
  const href = signedIn ? target : target === CONSOLE_HOME ? "/login" : loginHref(target);
  return (
    <Link href={href} className={className} style={style} onClick={() => {
      captureEntryClick(signedIn, placement, href, target);
      if (playbookCategory) trackProductEvent("waka_playbook_started", { category: playbookCategory, signed_in: signedIn, destination: signedIn ? "chat" : "login" });
    }}>
      {children ?? (
        <>
          {signedIn ? openConsole : start}
          {arrow ? <ArrowRight className="h-4 w-4" /> : null}
        </>
      )}
    </Link>
  );
}
