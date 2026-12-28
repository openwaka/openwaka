"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { sendJson } from "@/lib/api/real-client";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";

/** Disconnect for every chat app. It always asks first, and `hint` says what is lost. */
export function DisconnectButton({ app, hint, variant = "outline", request, onDisconnected }: {
  app: string;
  hint: string;
  variant?: "outline" | "destructive";
  request(): ReturnType<typeof sendJson>;
  onDisconnected(): void;
}) {
  const { t } = useLocale();
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const mounted = React.useRef(false);

  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function disconnect() {
    if (busy) return;
    setBusy(true);
    const { status, body } = await request();
    // Gone already: the member left, or a dialog noticed the removal first.
    if (!mounted.current) return;
    setBusy(false);
    setOpen(false);
    if (status === 200) onDisconnected();
    else toast.error(t(errorCopyKey(body.error ?? { status })));
  }

  return (
    <>
      <Button type="button" variant={variant} size={variant === "outline" ? "sm" : undefined} onClick={() => setOpen(true)}>
        {t("botsConfigureRemoveBtn")}
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("chatAppDisconnectTitle", { app })}</AlertDialogTitle>
            <AlertDialogDescription>{hint}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={busy} onClick={() => void disconnect()}>
              {busy ? <Loader2 className="motion-safe:animate-spin" aria-hidden /> : null}
              {t("botsConfigureRemoveBtn")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
