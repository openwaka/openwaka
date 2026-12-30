"use client";

import * as React from "react";

import { ChatView, type ChatPane } from "@/components/chat-view";
import { MAIN_CHAT, useChats, useChatWorkspace } from "@/components/chat-workspace";
import { ChatSkeleton } from "@/components/workbench-loading";
import { useWorkbenchOrg } from "@/components/workbench-state";
import type { ChatAppId } from "@/lib/chat-apps";
import { chatHref, lastReplyAt, openChat, showPane, type ChatPanes } from "@/lib/conversations";
import { useLocale } from "@/lib/i18n";
import { noteMainChatLeft, noteMainChatRead, readMainChat } from "@/lib/main-chat-read";
import { useOrgResource } from "@/lib/org-data";

/** How many conversations stream at once. A browser opens only six connections to a server without HTTP/2, and the page needs some. */
const STREAMS = 4;

/** The chat page: the member's main chat, or the conversation that the address names. */
export function ChatHost({ chatApps }: { chatApps: ChatAppId[] }) {
  const { orgId } = useWorkbenchOrg();
  // Another team's conversations are others.
  return orgId ? <Conversations key={orgId} orgId={orgId} chatApps={chatApps} /> : <ChatSkeleton />;
}

/**
 * Every conversation opened here keeps its own place on the page, hidden while another one shows. So its draft, its uploads and
 * the reply Waka is writing stay with it, and going back takes no loading.
 */
function Conversations({ orgId, chatApps }: { orgId: string; chatApps: ChatAppId[] }) {
  const { t } = useLocale();
  const workspace = useChatWorkspace();
  const { live, gone, draftId, keepDraft, report, retract, show, focus, takeFocus } = workspace;
  const { open: named, title, jobs, reload, update } = useChats();
  const open = named ?? { fresh: false };
  const current = open.id ?? MAIN_CHAT;
  const [panes, setPanes] = React.useState<ChatPanes>({ order: [current], recent: [current] });
  if (panes.recent[0] !== current) setPanes(showPane(panes, current, live));
  const reloadMain = useMainChat(orgId, current === MAIN_CHAT);

  const { id, fresh } = open;
  React.useEffect(() => {
    // A new conversation gets its ID here, and an old address of one that has begun since becomes that conversation's.
    const address = openChat(new URLSearchParams(window.location.search));
    if (address.fresh && (address.id ?? draftId) === id && (!address.id || !fresh)) window.history.replaceState(null, "", chatHref({ id, fresh }));
    if (id && fresh) keepDraft(id);
  }, [id, fresh, draftId, keepDraft]);

  // The server marks a conversation as read when the page reads it. The list learns it at its next read.
  const unread = [...jobs?.mine ?? [], ...jobs?.team ?? []].some((job) => job.id === id && job.state === "ready");
  React.useEffect(() => {
    if (!unread) return;
    const read = (list: NonNullable<typeof jobs>["mine"]) => list.map((job) => job.id === id && job.state === "ready" ? { ...job, state: "idle" as const, news: null } : job);
    void update((list) => list && { mine: read(list.mine), team: read(list.team) });
  }, [unread, id, update]);

  React.useEffect(() => {
    if (!id || !title) return;
    const before = document.title;
    document.title = `${title} · ${t("appName")}`;
    return () => { document.title = before; };
  }, [id, title, t]);

  // From another page only the list tells what Waka still works on.
  const leave = React.useEffectEvent(() => { if ([...live.values()].some(({ running }) => running)) void reload(); });
  React.useEffect(() => () => leave(), []);

  const pane = (chat: string): ChatPane => {
    const main = chat === MAIN_CHAT, active = chat === current;
    return {
      active, fresh: active && fresh, title: active ? title : undefined, streams: panes.recent.indexOf(chat) < STREAMS,
      focus, takeFocus: () => takeFocus(chat),
      onActivity: (activity) => report(chat, activity),
      onSend: (first) => {
        if (main) return;
        report(chat, { at: new Date().toISOString(), ...(first && { title: first }) });
        if (first && openChat(new URLSearchParams(window.location.search)).id === chat) window.history.replaceState(null, "", chatHref({ id: chat, fresh: false }));
      },
      onRefused: async () => {
        const list = await reload();
        if (!list || [...list.mine, ...list.team].some((job) => job.id === chat)) return false;
        retract(chat);
        if (openChat(new URLSearchParams(window.location.search)).id === chat) window.history.replaceState(null, "", chatHref({ id: chat, fresh: true }));
        return true;
      },
      onSettled: () => void (main ? reloadMain() : reload()),
      onRead: (messages) => { if (main) noteMainChatRead(orgId, lastReplyAt({ messages })); },
      onLeave: () => show({ fresh: false }),
    };
  };
  return panes.order.map((chat) => chat === current || !gone.has(chat) ? (
    <div key={chat} data-chat-pane={chat} hidden={chat !== current}>
      <ChatView chatApps={chatApps} jobId={chat === MAIN_CHAT ? undefined : chat} pane={pane(chat)} />
    </div>
  ) : null);
}

/** Watches the main chat while another conversation is open, for its row in the list. */
function useMainChat(orgId: string, open: boolean) {
  const { setMainMark } = useChatWorkspace();
  // What an earlier absence found out is old by now.
  const [visit, setVisit] = React.useState({ open, count: 0 });
  if (visit.open !== open) setVisit({ open, count: visit.count + 1 });
  // Before the read below, which has to know that the member just left.
  React.useLayoutEffect(() => open ? noteMainChatLeft : undefined, [open]);
  const { data, reload } = useOrgResource(open ? null : { key: `/eve/v1/web?unread#${orgId}:${visit.count}`, load: () => readMainChat(orgId) }, {
    revalidateOnFocus: true, refreshInterval: (latest) => latest?.mark === "working" ? 10_000 : 60_000,
  });
  const mark = open ? null : data?.mark ?? null;
  // Nobody watches it from another page, so its row says nothing there.
  React.useEffect(() => {
    setMainMark(mark);
    return () => setMainMark(null);
  }, [mark, setMainMark]);
  return reload;
}
