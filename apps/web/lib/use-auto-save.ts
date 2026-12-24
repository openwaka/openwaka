"use client";

import * as React from "react";
import { toast } from "sonner";

import type { sendJson } from "@/lib/api/real-client";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";

/**
 * Settings that save the moment they change. While a control's save runs it shows the new choice (`shown`) and is
 * disabled (`saving`). The other controls stay usable, so `apply` must change only what this save changed: a response
 * that arrives late cannot undo a newer choice made in another control. After a failure the control shows the saved
 * value again. Returns the response status.
 */
export function useAutoSave() {
  const { t } = useLocale();
  const [pending, setPending] = React.useState<Readonly<Record<string, unknown>>>({});
  const running = React.useRef(new Set<string>());

  async function save(control: string, value: unknown, request: () => ReturnType<typeof sendJson>, apply: (body: Record<string, unknown>) => void) {
    if (running.current.has(control)) return;
    running.current.add(control);
    setPending((current) => ({ ...current, [control]: value }));
    const { status, body } = await request();
    running.current.delete(control);
    const saved = status === 200 || status === 204;
    if (saved) apply(body);
    setPending((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== control)));
    if (saved) toast.success(t("connectorToastSaved"));
    else toast.error(t(errorCopyKey(body.error ?? { status })));
    return status;
  }

  return {
    save,
    saving: (control: string) => control in pending,
    busy: Object.keys(pending).length > 0,
    shown: <T,>(control: string, saved: T) => (control in pending ? pending[control] as T : saved),
  };
}
