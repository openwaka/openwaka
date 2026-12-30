"use client";

import { ChannelLogo } from "@/components/brand-icons";
import { CHANNEL_NAMES, ChannelConnected } from "@/components/channel-card";
import { DisconnectButton } from "@/components/disconnect-button";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { unbindOrgChannel } from "@/lib/api/real-client";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";

/**
 * The dialog behind Connect and Manage of every personal chat app. `connected` replaces the steps (`children`) with the
 * status and one line; `disconnectHint` says what disconnecting loses. `note` shows in both states.
 */
export function ChatAppDialog({ id, orgId, error, connected, disconnectHint, note, onDisconnected, onClose, children }: {
  id: "whatsapp" | "telegram" | "imessage";
  orgId: string;
  error?: string | null;
  connected?: { detail?: string; hint: React.ReactNode } | null;
  disconnectHint: string;
  note?: React.ReactNode;
  onDisconnected(): void;
  onClose(): void;
  children: React.ReactNode;
}) {
  const { t } = useLocale();
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3">
            <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-card">
              <ChannelLogo id={id} className="size-6" />
            </span>
            {CHANNEL_NAMES[id]}
          </DialogTitle>
        </DialogHeader>

        {error ? (
          <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
            {t(errorCopyKey(error))}
          </div>
        ) : null}

        {connected ? (
          <div className="space-y-2">
            <ChannelConnected detail={connected.detail} />
            <p className="text-sm text-muted-foreground">{connected.hint}</p>
          </div>
        ) : null}
        {note}
        {connected ? null : children}

        <DialogFooter>
          {connected ? (
            <DisconnectButton app={CHANNEL_NAMES[id]} variant="destructive" hint={disconnectHint}
              request={() => unbindOrgChannel(orgId, id)} onDisconnected={onDisconnected} />
          ) : null}
          <Button type="button" variant="outline" onClick={onClose}>{t("close")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
