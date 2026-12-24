"use client";

import * as React from "react";
import { Copy, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { PageLoadError, SearchInput } from "@/components/page-header";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { joinSlackChannels, readPublicSlackChannels } from "@/lib/api/real-client";
import { useLocale } from "@/lib/i18n";

type Channel = { id: string; name: string; topic: string; numMembers: number; isMember: boolean; isExternal: boolean };
const invite = "/invite @Waka";

export function SlackChannelOnboardingDialog({ orgId, workspace, onClose, onJoined, surface }: {
  surface: "setup" | "channels" | "settings";
  orgId: string; workspace: string; onClose: () => void; onJoined?: () => void;
}) {
  const { t } = useLocale();
  const [channels, setChannels] = React.useState<Channel[]>();
  const [retry, setRetry] = React.useState(0);
  const [error, setError] = React.useState(false);
  const [missingScope, setMissingScope] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [selected, setSelected] = React.useState<string[]>([]);
  const [saving, setSaving] = React.useState(false);
  const [failed, setFailed] = React.useState<string[]>([]);

  const track = React.useCallback((action: "shown" | "skipped" | "load_failed" | "missing_scope" | "copy_invite" | "submit") => {
    trackProductEvent("waka_slack_onboarding_channels", { org_id: orgId, surface, action });
  }, [orgId, surface]);
  const shown = React.useRef(false);
  React.useEffect(() => {
    if (!shown.current) track("shown");
    shown.current = true;
  }, [track]);

  function skip() {
    track("skipped");
    onClose();
  }

  React.useEffect(() => {
    let live = true;
    void readPublicSlackChannels(orgId).then(({ status, body }) => {
      if (!live) return;
      if (body.missingScope) {
        track("missing_scope");
        setMissingScope(true);
      } else if (status === 200 && Array.isArray(body.channels)) setChannels(body.channels);
      else {
        track("load_failed");
        setError(true);
      }
    });
    return () => { live = false; };
  }, [orgId, retry, track]);

  const search = query.trim().replace(/^#/, "").toLowerCase();
  const visible = channels?.filter(room => [room.name, room.topic].some(text => text.toLowerCase().includes(search))) ?? [];
  const internal = visible.filter(room => !room.isExternal && !room.isMember).map(room => room.id);

  async function join() {
    if (saving || !selected.length) return;
    track("submit");
    setSaving(true);
    const joined: string[] = [];
    const existing: string[] = [];
    const failures: string[] = [];
    let unknown = false;
    let reconnect = false;
    for (let start = 0; start < selected.length; start += 50) {
      const { status, body } = await joinSlackChannels(orgId, selected.slice(start, start + 50));
      if (status !== 200 || !Array.isArray(body.joined) || !Array.isArray(body.alreadyIn) || !Array.isArray(body.failed)) {
        unknown = true;
        break;
      }
      joined.push(...body.joined);
      existing.push(...body.alreadyIn);
      failures.push(...body.failed.map(item => item.id));
      if (body.missingScope) {
        reconnect = true;
        break;
      }
    }
    setSaving(false);
    setFailed(failures);
    if (reconnect) track("missing_scope");
    setMissingScope(reconnect);
    const completed = new Set([...joined, ...existing]);
    if (completed.size) {
      setChannels(current => current?.map(room => completed.has(room.id) ? { ...room, isMember: true } : room));
      onJoined?.();
    }
    setSelected(failures);
    if (unknown) {
      toast.error(t("slackJoinUnknown"));
      setError(true);
    } else if (!reconnect) {
      const message = t("slackJoinResult", { joined: joined.length, existing: existing.length, failed: failures.length });
      const ids = failures.length ? failures : joined;
      const names = channels?.filter(room => ids.includes(room.id)).slice(0, 4).map(room => "#" + room.name);
      if (names && ids.length > names.length) names.push("…");
      const description = names?.join(", ");
      if (failures.length) {
        setQuery("");
        toast.error(message, { description });
      } else {
        toast.success(message, { description });
        onClose();
      }
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !saving) skip(); }}>
      <DialogContent className="flex max-h-[90dvh] flex-col overflow-y-auto p-5 sm:max-w-lg sm:p-6" showCloseButton={!saving}>
        <DialogHeader className="pr-7">
          <DialogTitle>{t("slackJoinTitle")}</DialogTitle>
          <DialogDescription className="break-words">
            {t("slackJoinHint", { workspace })}{" "}
            <button type="button" title={t("skillsCopy")} className="inline-flex items-center gap-1 rounded bg-muted px-1.5 text-foreground"
              onClick={() => {
                track("copy_invite");
                void navigator.clipboard.writeText(invite).then(() => toast.success(t("chatCopied")), () => toast.error(t("chatCopyFailed")));
              }}>
              <code className="select-all">{invite}</code><Copy className="size-3" aria-hidden />
            </button>
          </DialogDescription>
        </DialogHeader>
        {missingScope ? (
          <div role="alert" className="space-y-3 rounded-xl bg-muted p-4">
            <p>{t("slackJoinLegacy")}</p>
            <a href={`/api/orgs/${encodeURIComponent(orgId)}/channels/slack/install?reconnect=1`}
              className={buttonVariants({ className: "h-auto min-h-9 w-full text-center whitespace-normal" })}>{t("slackJoinReconnect")}</a>
          </div>
        ) : error ? (
          <PageLoadError message={t("slackJoinError")} onRetry={() => { setError(false); setChannels(undefined); setRetry(n => n + 1); }} />
        ) : !channels ? (
          <Loader2 aria-label={t("liveDataLoading")} className="mx-auto my-8 size-5 animate-spin text-muted-foreground" />
        ) : (
          <>
            <div className="space-y-2">
              <SearchInput wrapperClassName="sm:w-full" placeholder={t("slackJoinSearch")} value={query} onChange={e => setQuery(e.target.value)} />
              <div className="flex flex-wrap justify-between gap-1 text-[13px]">
                <button type="button" className="font-medium hover:underline disabled:opacity-50" disabled={saving || !internal.length}
                  onClick={() => setSelected([...new Set([...selected, ...internal])])}>{t("slackJoinAll")}</button>
                <button type="button" className="text-muted-foreground hover:underline disabled:opacity-50" disabled={saving || !selected.length}
                  onClick={() => setSelected([])}>{t("slackJoinClear")}</button>
              </div>
            </div>
            <ul className="max-h-80 min-h-16 divide-y overflow-y-auto rounded-xl border">
              {!visible.length && <li className="p-5 text-center text-muted-foreground">{t("slackChannelsNoMatches")}</li>}
              {visible.map(room => (
                <li key={room.id}>
                  <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-muted/50 has-disabled:cursor-default">
                    <input type="checkbox" className="size-4 shrink-0 accent-primary" aria-label={"#" + room.name}
                      disabled={room.isMember || saving} checked={room.isMember || selected.includes(room.id)}
                      onChange={e => setSelected(e.target.checked ? [...selected, room.id] : selected.filter(id => id !== room.id))} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium" title={room.name}>#{room.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">{t("slackJoinMembers", { count: room.numMembers })}</span>
                    </span>
                    {room.isExternal && <span className="rounded bg-muted px-1.5 py-0.5 text-xs">{t("slackChannelsExternalLabel")}</span>}
                    {room.isMember && <span className="text-xs text-success">{t("slackJoinMember")}</span>}
                    {failed.includes(room.id) && <span className="text-xs text-destructive">{t("slackJoinFailed")}</span>}
                  </label>
                </li>
              ))}
            </ul>
          </>
        )}
        <DialogFooter>
          <Button variant="ghost" disabled={saving} onClick={skip}>{t("slackJoinSkip")}</Button>
          {!missingScope && !error && <Button onClick={join} disabled={!selected.length || saving} className="h-auto min-h-9 whitespace-normal">
            {saving && <Loader2 className="animate-spin" aria-hidden />}
            {t(selected.length === 1 ? "slackJoinOne" : "slackJoinSubmit", { count: selected.length })}
          </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
