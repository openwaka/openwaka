"use client";

import * as React from "react";
import Link from "next/link";
import { NotFoundIllustration, StatusPage } from "@/components/status-page";
import { LocalePicker } from "@/components/locale-picker";
import { htmlLanguage, isLocale, acceptLanguageLocale, LOCALE_COOKIE_KEY, LOCALE_STORAGE_KEY, type Locale } from "@/lib/locale";
import { CONSOLE_HOME } from "@/lib/auth/post-auth-destination";

const listeners = new Set<() => void>();

/** Use the language preference saved by the workbench switcher, falling back to the cookie and then English. */
function readLocale(): Locale {
  try {
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (isLocale(stored)) return stored;
  } catch {
    // Fall back to the cookie when storage is disabled.
  }
  const cookie = document.cookie.match(new RegExp(`(?:^|; )${LOCALE_COOKIE_KEY}=([^;]+)`));
  return isLocale(cookie?.[1]) ? cookie[1] : (acceptLanguageLocale(navigator.languages.join(",")) ?? "en");
}

function writeLocale(next: Locale) {
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
  } catch {
    // Use only the cookie when storage is disabled.
  }
  document.cookie = `${LOCALE_COOKIE_KEY}=${next}; path=/; max-age=31536000; samesite=lax`;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The root 404 in the shared status layout (StatusPage). Render in English on the server and apply the local preference after mount. */
export function NotFoundView({ buttonClassName, secondaryButtonClassName }: { buttonClassName: string; secondaryButtonClassName: string }) {
  const locale = React.useSyncExternalStore(subscribe, readLocale, () => "en" as const);
  const zh = locale === "zh";

  React.useEffect(() => {
    document.documentElement.lang = htmlLanguage(locale);
  }, [locale]);

  const copy = zh
    ? { title: "页面不存在", description: "链接可能有误，或者页面已经移走了。", primary: "返回 Setall", secondary: "回到首页", help: "还是不行？", support: "联系支持" }
    : locale === "pt-BR"
      ? { title: "Página não encontrada", description: "O link pode estar errado ou a página mudou de lugar.", primary: "Voltar à Setall", secondary: "Ir para a página inicial", help: "Ainda com problemas?", support: "Fale com o suporte" }
      : locale === "de"
        ? { title: "Seite nicht gefunden", description: "Der Link ist möglicherweise falsch, oder die Seite wurde verschoben.", primary: "Zurück zu Setall", secondary: "Zur Startseite", help: "Weiterhin Probleme?", support: "Support kontaktieren" }
      : { title: "Page not found", description: "The link may be wrong, or the page has moved.", primary: "Back to Setall", secondary: "Go to homepage", help: "Still stuck?", support: "Contact support" };

  return (
    <StatusPage
      illustration={<NotFoundIllustration />}
      title={copy.title}
      description={copy.description}
      aside={
        <>
          {copy.help}{" "}
          <Link href="/support" className="font-medium text-primary hover:underline">
            {copy.support}
          </Link>
        </>
      }
      footer={<LocalePicker locale={locale} onChange={writeLocale} />}
    >
      <Link href={CONSOLE_HOME} className={buttonClassName}>
        {copy.primary}
      </Link>
      <Link href="/" className={secondaryButtonClassName}>
        {copy.secondary}
      </Link>
    </StatusPage>
  );
}
