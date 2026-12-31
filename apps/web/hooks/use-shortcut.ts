"use client";

import * as React from "react";

import { useLocale } from "@/lib/i18n";

const never = () => () => {};

/** How the keyboard in front of the member writes a shortcut with its main modifier key, such as ⌘K. */
export function useShortcut(key: string) {
  const { locale } = useLocale();
  const apple = React.useSyncExternalStore(never, () => /^(?:Mac|iP)/.test(navigator.platform), () => false);
  return apple ? `⌘${key}` : `${locale === "de" ? "Strg" : "Ctrl"}+${key}`;
}
