"use client";

import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { toast } from "sonner";

import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";

type Result = { error?: { code?: string; message?: string; status?: number } | null };
/** What our own API answered to a save. */
export const saveResult = ({ status, body }: { status: number; body?: Record<string, unknown> | null }): Result =>
  ({ error: status === 200 || status === 204 ? null : { code: typeof body?.error === "string" ? body.error : undefined, status } });

type Save = { action: () => Promise<Result>; onSaved?: () => void };
type State = { status: "saving" } | { status: "saved" } | { status: "failed"; reason: string; again?: Save };
export type SettingSave = { status: "saving" } | { status: "saved" } | { status: "failed"; reason: string; retry?: () => void };

/**
 * Settings that save by themselves, each on its own: whether one is being saved, was just saved, or was not and why.
 * A change made while the same setting is being saved goes out right after it, so the last one always wins.
 */
export function useSettingSaves() {
  const { t } = useLocale();
  const [states, setStates] = useState<Record<string, State | undefined>>({});
  const busy = useRef(new Set<string>());
  const waiting = useRef(new Map<string, Save>());
  /** Why what they chose is still not saved, by setting. */
  const unsaved = useRef(new Map<string, string>());
  const mounted = useRef(true);
  // The reason stands beside the control and goes with the page, sometimes before anyone could read it.
  const leave = useEffectEvent(() => {
    mounted.current = false;
    const [reason] = unsaved.current.values();
    if (reason) toast.error(t("settingNotSaved", { reason }));
  });
  useEffect(() => {
    mounted.current = true;
    return () => leave();
  }, []);

  const set = useCallback((key: string, value?: State) => {
    unsaved.current.delete(key);
    setStates((all) => ({ ...all, [key]: value }));
  }, []);

  const save = useCallback(async (key: string, action: Save["action"], onSaved?: () => void) => {
    if (busy.current.has(key)) return void waiting.current.set(key, { action, onSaved });
    busy.current.add(key);
    let next: Save | undefined = { action, onSaved };
    while (next) {
      const current: Save = next;
      waiting.current.delete(key);
      set(key, { status: "saving" });
      const { error } = await current.action().catch((failure: unknown): Result => ({ error: { message: failure instanceof Error ? failure.message : undefined } }));
      next = waiting.current.get(key);
      if (next) continue;
      if (error) {
        const reason = t(errorCopyKey(error));
        set(key, { status: "failed", reason, again: current });
        if (mounted.current) unsaved.current.set(key, reason);
        else toast.error(t("settingNotSaved", { reason }));
      } else {
        const saved: State = { status: "saved" };
        set(key, saved);
        setTimeout(() => setStates((all) => (all[key] === saved ? { ...all, [key]: undefined } : all)), 3000);
        current.onSaved?.();
      }
    }
    busy.current.delete(key);
  }, [set, t]);

  /** Says why a value was not even sent. */
  const refuse = useCallback((key: string, reason: string) => set(key, { status: "failed", reason }), [set]);
  const clear = useCallback((key: string) => set(key), [set]);

  const saves: Record<string, SettingSave | undefined> = {};
  for (const [key, state] of Object.entries(states)) {
    const again = state?.status === "failed" ? state.again : undefined;
    saves[key] = state?.status !== "failed" ? state : {
      status: "failed", reason: state.reason,
      // Leaving the field to press Retry has already sent it again.
      retry: again && (() => { if (!busy.current.has(key)) void save(key, again.action, again.onSaved); }),
    };
  }
  return { saves, save, refuse, clear };
}
