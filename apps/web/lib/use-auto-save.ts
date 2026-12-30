"use client";

import * as React from "react";

import { saveResult, useSettingSaves } from "@/hooks/use-setting-saves";
import type { sendJson } from "@/lib/api/real-client";

/**
 * Settings that save the moment they change. While a control's save runs it shows the new choice (`shown`) and is
 * disabled (`saving`). The other controls stay usable, so `apply` must change only what this save changed: a response
 * that arrives late cannot undo a newer choice made in another control. After a failure the control shows the saved
 * value again. `saves` is what to say beside each control. Returns the response status.
 */
export function useAutoSave() {
  const { saves, save: send } = useSettingSaves();
  const [pending, setPending] = React.useState<Readonly<Record<string, unknown>>>({});
  const running = React.useRef(new Set<string>());

  async function save(control: string, value: unknown, request: () => ReturnType<typeof sendJson>, apply: (body: Record<string, unknown>) => void) {
    if (running.current.has(control)) return;
    let status: number | undefined;
    // Retry runs all of this again.
    await send(control, async () => {
      running.current.add(control);
      setPending((current) => ({ ...current, [control]: value }));
      const response = await request();
      const result = saveResult(response);
      status = response.status;
      running.current.delete(control);
      if (!result.error) apply(response.body);
      setPending((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== control)));
      return result;
    });
    return status;
  }

  return {
    save,
    saves,
    saving: (control: string) => control in pending,
    busy: Object.keys(pending).length > 0,
    shown: <T,>(control: string, saved: T) => (control in pending ? pending[control] as T : saved),
  };
}
