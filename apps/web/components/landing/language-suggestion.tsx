"use client";

import * as React from "react";
import { Globe, X } from "lucide-react";
import { getPathname, usePathname } from "@/i18n/navigation";
import { acceptLanguageLocale, htmlLanguage, isLocale, LOCALE_COOKIE_KEY, LOCALE_STORAGE_KEY, type Locale } from "@/lib/locale";
import { rememberLocale } from "@/lib/locale-preference";

/** The bar's text in each language, written in that language. */
export type LanguageOffer = { text: string; action: string; dismiss: string };

/** Languages the visitor turned the bar down for, so it does not come back. */
const DISMISSED_KEY = "waka_language_bar_dismissed";

/** The language this visitor wants: one they picked before (workbench or public pages), else their browser's first supported one. */
function preferredLocale(): Locale | null {
  try {
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (isLocale(stored)) return stored;
  } catch {
    // Fall back to the cookie when storage is disabled.
  }
  const cookie = document.cookie.match(new RegExp(`(?:^|; )${LOCALE_COOKIE_KEY}=([^;]+)`))?.[1];
  if (isLocale(cookie)) return cookie;
  return acceptLanguageLocale(navigator.languages.join(","));
}

function dismissed(): string[] {
  try {
    return JSON.parse(window.localStorage.getItem(DISMISSED_KEY) ?? "[]");
  } catch {
    return [];
  }
}

/**
 * Public pages never redirect by browser language (i18n/routing.ts). When this visitor prefers another language we have,
 * a compact prompt leaves the navigation accessible and disappears when they start reading.
 * Explicit dismissal also remembers the choice for later visits.
 */
export function LanguageSuggestion({ locale, offers }: { locale: Locale; offers: Record<Locale, LanguageOffer> }) {
  const pathname = usePathname();
  const prompt = React.useRef<HTMLElement>(null);
  const [suggested, setSuggested] = React.useState<Locale | null>(null);

  React.useEffect(() => {
    const preferred = preferredLocale();
    const offer = preferred && preferred !== locale && !dismissed().includes(preferred) ? preferred : null;
    // Reads browser-only state after hydration, so the prerendered HTML stays the same for every visitor.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSuggested(offer);
  }, [locale]);

  React.useEffect(() => {
    if (!suggested) return;
    const hideWhenReading = () => {
      if (window.scrollY > 64 && !prompt.current?.contains(document.activeElement)) setSuggested(null);
    };
    window.addEventListener("scroll", hideWhenReading, { passive: true });
    return () => window.removeEventListener("scroll", hideWhenReading);
  }, [suggested]);

  // An ad is written in the language it was bought for, and its page has the sign-in buttons where this would sit.
  if (!suggested || pathname.startsWith("/for/")) return null;
  const offer = offers[suggested];
  const close = () => {
    try {
      window.localStorage.setItem(DISMISSED_KEY, JSON.stringify([...dismissed(), suggested]));
    } catch {
      // Dismiss for this visit if storage is disabled.
    }
    setSuggested(null);
  };

  return (
    <aside
      ref={prompt}
      lang={htmlLanguage(suggested)}
      aria-label={offer.text}
      className="fixed right-3 bottom-[max(12px,env(safe-area-inset-bottom))] z-40 max-w-[calc(100%-24px)] rounded-2xl border border-[#dcd6c9] bg-[#fffefa] shadow-lg animate-in slide-in-from-bottom-2 duration-200 motion-reduce:animate-none sm:right-6 sm:bottom-6"
    >
      <div className="flex items-center gap-2 py-2 pr-1.5 pl-4 text-sm sm:gap-3">
        <Globe aria-hidden className="size-4 shrink-0 text-[#5E5E5E]" />
        <p className="hidden text-pretty text-[#49483f] sm:block">{offer.text}</p>
        <a
          href={getPathname({ href: pathname, locale: suggested })}
          hrefLang={htmlLanguage(suggested)}
          onClick={() => rememberLocale(suggested)}
          className="inline-flex min-h-10 items-center rounded-lg bg-[#142cc6] px-3 font-medium text-white transition-colors hover:bg-[#333333]"
        >
          {offer.action}
        </a>
        <button type="button" aria-label={offer.dismiss} onClick={close} className="inline-flex size-10 shrink-0 cursor-pointer items-center justify-center text-[#5E5E5E] transition-colors hover:bg-[#F4F4F4] hover:text-[#111111]">
          <X aria-hidden className="size-4" />
        </button>
      </div>
    </aside>
  );
}
