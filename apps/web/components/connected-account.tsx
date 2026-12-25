"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { CONNECTED_ACCOUNT_COPY, disconnectOutcome, type AccountKind, type DisconnectStatus } from "@/lib/connected-account-copy";
import { useLocale } from "@/lib/i18n";

type Status = DisconnectStatus | "connected";
const STATUSES: readonly string[] = ["connected", "disconnected", "gone", "admin_required", "failed", "unknown"] satisfies Status[];
const PATH = "/eve/v1/connected-account";

async function ask(url: string, init?: RequestInit): Promise<Status> {
  try {
    const { status } = await (await fetch(url, init)).json() as { status?: string };
    return status && STATUSES.includes(status) ? status as Status : "failed";
  } catch {
    return "failed";
  }
}

/** Under the message that tells an admin who connected an ad or social account: what that means, and one click to undo it. */
export function ConnectedAccountCard({ kind, id }: { kind: AccountKind; id: string }) {
  const { locale } = useLocale();
  const copy = CONNECTED_ACCOUNT_COPY[locale];
  // The button is there before the first answer: the server checks the account and the role on the click anyway.
  const [status, setStatus] = React.useState<Status>("connected");
  const [answered, setAnswered] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    let current = true;
    void ask(`${PATH}?${new URLSearchParams({ kind, id })}`).then(found => {
      if (current && (found === "gone" || found === "admin_required")) setStatus(found);
    });
    return () => { current = false; };
  }, [kind, id]);

  async function disconnect() {
    setBusy(true);
    setStatus(await ask(PATH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind, id }) }));
    setAnswered(true);
    setBusy(false);
  }

  const open = status === "connected" || status === "failed" || status === "unknown";
  return (
    <div data-slot="connected-account" data-status={status} className="mt-3 max-w-[640px] rounded-xl border border-border bg-card px-4 py-3">
      {open ? <p className="text-sm leading-6 break-words text-muted-foreground">{copy.body[kind]}</p> : null}
      <p role="status" className="text-sm leading-6 break-words empty:hidden">
        {status === "connected" || (status === "failed" && !answered) ? null : disconnectOutcome(status, copy)}
      </p>
      {open ? (
        <Button variant="outline" className="mt-3" disabled={busy} onClick={() => void disconnect()}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : null}
          {copy.disconnect}
        </Button>
      ) : null}
    </div>
  );
}
