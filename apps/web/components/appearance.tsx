"use client";

import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

import { trackProductEvent } from "@/lib/analytics/product-client";
import { APPEARANCE_COOKIE, parseAppearance, serializeAppearance, showsDark, type Appearance, type AppearanceKey } from "@/lib/appearance";

type AppearanceValue = {
  appearance: Appearance;
  change<Key extends AppearanceKey>(key: Key, value: Appearance[Key]): void;
};

const AppearanceContext = createContext<AppearanceValue>({ appearance: parseAppearance(undefined), change: () => {} });

export function useAppearance() {
  return useContext(AppearanceContext);
}

function remember(appearance: Appearance) {
  const value = serializeAppearance(appearance);
  document.cookie = `${APPEARANCE_COOKIE}=${value}; path=/; max-age=${value ? 31536000 : 0}; samesite=lax`;
}

/** `initial` is what the server read from the cookie and rendered on `<html>`. */
export function AppearanceProvider({ initial, children }: { initial: Appearance; children: React.ReactNode }) {
  const [appearance, setAppearance] = useState(initial);
  const { theme, font } = appearance;
  const pathname = usePathname() ?? "";

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.font = font;
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => root.classList.toggle("dark", showsDark(theme, system.matches, pathname));
    apply();
    if (theme !== "system") return;
    system.addEventListener("change", apply);
    return () => system.removeEventListener("change", apply);
  }, [theme, font, pathname]);

  const change = useCallback<AppearanceValue["change"]>((key, value) => {
    if (appearance[key] === value) return;
    const next = { ...appearance, [key]: value };
    setAppearance(next);
    remember(next);
    trackProductEvent("waka_preference_changed", { scope: "browser", setting_class: key });
  }, [appearance]);

  const value = useMemo(() => ({ appearance, change }), [appearance, change]);
  return <AppearanceContext.Provider value={value}>{children}</AppearanceContext.Provider>;
}
