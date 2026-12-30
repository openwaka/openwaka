"use client";

import * as React from "react";
import type { AccountKind } from "@waka/protocol/web-chat";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { disconnectServiceAccount, fetchIntegrations } from "@/lib/api/real-client";
import { CONNECTED_ACCOUNT_COPY, disconnectOutcome, type DisconnectStatus } from "@/lib/connected-account-copy";
import { useLocale } from "@/lib/i18n";
import { isIntegrations } from "@/lib/unified-catalog";

type Status = DisconnectStatus | "connected";

async function disconnected(orgId: string, kind: AccountKind, id: string): Promise<DisconnectStatus> {
  const { status, body } = await disconnectServiceAccount(orgId, kind, id);
  if (status === 200) return "disconnected";
  return status === 404 ? "gone" : status === 403 ? "admin_required" : body.error === "outcome_unknown" ? "unknown" : "failed";
}

/** Under the message that tells an admin who connected an ad or social account: what that means, and one click to undo it. */
export function ConnectedAccountCard({ orgId, kind, id }: { orgId: string; kind: AccountKind; id: string }) {
  const { locale } = useLocale();
  const copy = CONNECTED_ACCOUNT_COPY[locale];
  // The button is there before the first answer: the server checks the account and the role on the click anyway.
  const [status, setStatus] = React.useState<Status>("connected");
  const [answered, setAnswered] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    let current = true;
    void fetchIntegrations(orgId).then(({ status: code, body }) => {
      if (!current || code !== 200 || !isIntegrations(body)) return;
      if (!body.canManage) setStatus("admin_required");
      else if (!body.unavailable.includes(kind) && !body.accounts.some(account => account.source === kind && account.targetId === id)) setStatus("gone");
    });
    return () => { current = false; };
  }, [orgId, kind, id]);

  async function disconnect() {
    setBusy(true);
    setStatus(await disconnected(orgId, kind, id));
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
