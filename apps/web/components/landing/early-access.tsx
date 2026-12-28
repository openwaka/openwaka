"use client";

import { createContext, useContext } from "react";
import { usePathname } from "next/navigation";
import { localePrefix } from "@/i18n/routing";
import { APPLY_PATH } from "@/lib/early-access-config";
import type { Locale } from "@/lib/locale";
import type { EarlyAccessCopy } from "./early-access-copy";
import { captureEntryClick } from "@/lib/analytics/client";
import { useSignedIn } from "./use-signed-in";

type Access = { locale: Locale; copy: EarlyAccessCopy } | null;
const EarlyAccessContext = createContext<Access>(null);

export function EarlyAccessProvider({ value, children }: { value: Access; children: React.ReactNode }) {
  return <EarlyAccessContext value={value}>{children}</EarlyAccessContext>;
}

export function useEarlyAccess() {
  const value = useContext(EarlyAccessContext);
  const pathname = usePathname();
  if (!value) return null;
  const prefix = localePrefix(value.locale);
  // Prerendered routes can include /en or /pt-BR; public URLs use no English prefix and lowercase /pt-br.
  const path = pathname?.replace(/^\/(?:en|zh|pt-br|de)(?=\/|$)/i, "");
  const source = (path || "/").replace(/^\/+|\/+$/g, "").replace(/[^a-z0-9]+/gi, "-").toLowerCase() || "home";
  return { ...value, source, href: `${prefix}${APPLY_PATH}?from=${source}` };
}

/** One link and one accessible name; the stub is part of the link, never another control. */
export function AccessTicket({ copy }: { copy: EarlyAccessCopy }) {
  return <>
    <span className="access-ticket-main"><strong>{copy.apply}</strong><span>{copy.time}</span></span>
    <span className="access-ticket-stub"><span className="access-ticket-amount">{copy.amount}</span><span>{copy.credits}{copy.comma.trimEnd()}<br /><span>{copy.approval}</span></span></span>
  </>;
}

export function EarlyAccessBanner() {
  const access = useEarlyAccess();
  const signedIn = useSignedIn();
  if (!access || access.source === "home") return null;
  return <a href={access.href} className="access-banner" onClick={() => captureEntryClick(signedIn, "navigation", access.href, access.href)}>
    <span>{access.copy.apply}{access.copy.sentenceEnd}</span><strong>{access.copy.amount} {access.copy.credits}{access.copy.comma}{access.copy.approval}</strong>
  </a>;
}
