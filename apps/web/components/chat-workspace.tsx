"use client";

import * as React from "react";
import { usePathname, useSearchParams } from "next/navigation";

import { useWorkbenchOrg } from "@/components/workbench-state";
import { sendJson } from "@/lib/api/real-client";
import { chatGroups, chatHref, conversationsIn, newConversationId, openChat, type ChatMark, type ChatRow, type Kept, type LiveChat, type OpenChat } from "@/lib/conversations";
import { useLocale } from "@/lib/i18n";
import { orgResources, useOrgResource, usePlaceJob } from "@/lib/org-data";
import type { Job, JobChange, JobList } from "@waka/protocol/api";

/** Stands in for the main chat, which has no ID, where the conversations on the page are told apart. */
export const MAIN_CHAT = "main";

/** A conversation that was just archived, as its row was. `undo` brings it back, and `tell` offers that in a note where the list does not show. */
export type PutAway = { row: ChatRow; undo: () => void; tell: () => void };

type ChatWorkspace = {
  /** What this page knows of its conversations before the server's list does, by ID. */
  live: ReadonlyMap<string, LiveChat>;
  report: (id: string, change: Partial<LiveChat>) => void;
  /** The first message was not taken, so nobody wrote in this conversation yet. */
  retract: (id: string) => void;
  /** The conversations deleted here. */
  gone: ReadonlySet<string>;
  forget: (id: string) => void;
  /** What the member changed about their conversations and the server has not answered yet. */
  kept: readonly Kept[];
  /** Renames, pins or archives a conversation. The page shows it at once and takes it back when the server refuses, which null tells. */
  keep: (id: string, change: JobChange) => Promise<Job | null>;
  /** What was archived a moment ago, by ID. The list offers the way back where the row stood. */
  away: ReadonlyMap<string, PutAway>;
  putAway: (id: string, entry: PutAway | null) => void;
  /** The ID of the next new conversation. It stays until the first message, so an unsent draft is found again. */
  draftId: string;
  keepDraft: (id: string) => void;
  /** How the main chat stands while another conversation is open. */
  mainMark: ChatMark | null;
  setMainMark: (mark: ChatMark | null) => void;
  /** Opens a conversation on the chat page without a trip to the server. With `write` the cursor goes into its message box. */
  show: (chat: OpenChat, write?: boolean) => void;
  /** What a link to a conversation does: on the chat page it opens it there, elsewhere the link goes to that page. */
  follow: (event: { preventDefault(): void }, chat: OpenChat, options?: { write?: boolean; inSheet?: boolean }) => void;
  /** The address of a new conversation, or of the one that is open and still without a message. */
  newChat: () => OpenChat;
  /**
   * What gets the focus when a sheet or the search closes: the message box if a conversation was opened from it, or if one has
   * loaded behind the search. False while the search opens, which takes it.
   */
  afterSheet: () => HTMLElement | boolean;
  /** The search over the page. */
  searching: boolean;
  search: (open: boolean) => void;
  /**
   * Counts the requests for the cursor. `takeFocus` gives it to the conversation it is meant for, once. A conversation that is
   * `busy`, because the member types elsewhere by then, does not get it. Only behind the search the request stands until that closes.
   */
  focus: number;
  takeFocus: (id: string, busy: boolean) => boolean;
};

const ChatWorkspaceContext = React.createContext<ChatWorkspace | null>(null);

export function useChatWorkspace(): ChatWorkspace {
  const context = React.useContext(ChatWorkspaceContext);
  if (!context) throw new Error("useChatWorkspace must be used within ChatWorkspaceProvider.");
  return context;
}

type State = { orgId: string | null; draftId: string; live: ReadonlyMap<string, LiveChat>; gone: ReadonlySet<string>; kept: readonly Kept[]; away: ReadonlyMap<string, PutAway>; mainMark: ChatMark | null };
const begin = (orgId: string | null): State => ({ orgId, draftId: newConversationId(), live: new Map(), gone: new Set(), kept: [], away: new Map(), mainMark: null });

/** State that the list of conversations (in the shell) and the chat page share. It must render without a router, as the shell's landmark test does. */
export function ChatWorkspaceProvider({ children }: { children: React.ReactNode }) {
  const { orgId } = useWorkbenchOrg();
  const [state, setState] = React.useState(() => begin(orgId));
  // Another team's conversations are others.
  if (state.orgId !== orgId) setState(begin(orgId));
  const [focus, setFocus] = React.useState(0);
  const wanted = React.useRef<string | null>(null);

  const report = React.useCallback((id: string, change: Partial<LiveChat>) => setState((current) => {
    const before = current.live.get(id) ?? { running: false, held: false }, after = { ...before, ...change };
    if ((["title", "at", "running", "held"] as const).every((key) => before[key] === after[key])) return current;
    // The next new conversation is another one.
    return { ...current, live: new Map(current.live).set(id, after), ...(after.title !== undefined && current.draftId === id && { draftId: newConversationId() }) };
  }), []);
  const retract = React.useCallback((id: string) => setState((current) => {
    const live = new Map(current.live);
    live.delete(id);
    return { ...current, live, draftId: id };
  }), []);
  const forget = React.useCallback((id: string) => setState((current) => {
    const live = new Map(current.live);
    live.delete(id);
    return { ...current, live, gone: new Set(current.gone).add(id) };
  }), []);
  const place = usePlaceJob();
  /** The change on its way. The next one waits for it, because the last pinned conversation is on top. */
  const sending = React.useRef<Promise<unknown>>(null);
  const keep = React.useCallback(async (id: string, change: JobChange) => {
    if (!orgId) return null;
    const mine: Kept = { id, change, at: new Date().toISOString() }, before = sending.current;
    setState((current) => ({ ...current, kept: [...current.kept, mine] }));
    const sent = (async () => {
      await before;
      const { status, body } = await sendJson(`/api/orgs/${orgId}/jobs/${id}`, "PATCH", change);
      return status === 200 ? body as unknown as Job : null;
    })();
    sending.current = sent;
    const job = await sent;
    if (job) place(orgId, id, job);
    setState((current) => ({ ...current, kept: current.kept.filter((one) => one !== mine) }));
    return job;
  }, [orgId, place]);
  const putAway = React.useCallback((id: string, entry: PutAway | null) => setState((current) => {
    if (!entry && !current.away.has(id)) return current;
    const away = new Map(current.away);
    if (entry) away.set(id, entry);
    else away.delete(id);
    return { ...current, away };
  }), []);
  const keepDraft = React.useCallback((id: string) => setState((current) => current.draftId === id ? current : { ...current, draftId: id }), []);
  const setMainMark = React.useCallback((mainMark: ChatMark | null) => setState((current) => current.mainMark === mainMark ? current : { ...current, mainMark }), []);
  const want = React.useCallback((chat: OpenChat) => {
    wanted.current = chat.id ?? MAIN_CHAT;
    setFocus((count) => count + 1);
  }, []);
  const show = React.useCallback((chat: OpenChat, write = false) => {
    if (write) want(chat);
    const href = chatHref(chat);
    if (window.location.pathname + window.location.search !== href) window.history.pushState(null, "", href);
  }, [want]);
  const writes = React.useRef(false);
  const follow = React.useCallback<ChatWorkspace["follow"]>((event, chat, { write = false, inSheet = false } = {}) => {
    writes.current = write && inSheet;
    if (window.location.pathname === "/chat") {
      event.preventDefault();
      show(chat, write);
    } else if (write) want(chat);
  }, [show, want]);
  const [searching, setSearching] = React.useState(false);
  const opening = React.useRef(false);
  const search = React.useCallback((open: boolean) => {
    opening.current = open;
    setSearching(open);
  }, []);
  const afterSheet = React.useCallback(() => {
    if (opening.current) return false;
    const pane = document.querySelector<HTMLElement>("[data-chat-pane]:not([hidden])"), due = !!pane && pane.dataset.chatPane === wanted.current;
    const composer = (writes.current || due) && pane?.querySelector<HTMLElement>("textarea[name=message]");
    writes.current = false;
    if (composer && due) wanted.current = null;
    return composer || true;
  }, []);
  const { draftId } = state;
  const newChat = React.useCallback((): OpenChat => {
    const open = window.location.pathname === "/chat" && openChat(new URLSearchParams(window.location.search));
    return { id: open && open.fresh && open.id || draftId, fresh: true };
  }, [draftId]);
  const takeFocus = React.useCallback((id: string, busy: boolean) => {
    if (wanted.current !== id || (busy && opening.current)) return false;
    wanted.current = null;
    return !busy;
  }, []);

  const value = React.useMemo<ChatWorkspace>(() => ({
    live: state.live, gone: state.gone, kept: state.kept, away: state.away, draftId: state.draftId, mainMark: state.mainMark,
    report, retract, forget, keep, putAway, keepDraft, setMainMark, show, follow, newChat, afterSheet, searching, search, focus, takeFocus,
  }), [state, report, retract, forget, keep, putAway, keepDraft, setMainMark, show, follow, newChat, afterSheet, searching, search, focus, takeFocus]);
  return <ChatWorkspaceContext.Provider value={value}>{children}</ChatWorkspaceContext.Provider>;
}

const works = (list: JobList | undefined) => [...list?.mine ?? [], ...list?.team ?? []].some(({ conversation, state }) => conversation && state === "working");

/** The member's conversations and, on the chat page, the one the address names. Reads the address, so it needs a Suspense boundary. */
export function useChats() {
  const { t } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const { live, kept, draftId } = useChatWorkspace();
  const { data, error, reload: reloadList } = useOrgResource(orgId ? orgResources.jobs(orgId) : null, {
    revalidateOnFocus: true, refreshInterval: (list) => works(list) ? 10_000 : 60_000,
  });
  const { data: archive, reload: reloadArchive } = useOrgResource(orgId ? orgResources.jobs(orgId, true) : null, { revalidateOnFocus: true });
  const reload = React.useCallback(async () => {
    const [list, archived] = await Promise.all([reloadList(), reloadArchive()]);
    return list && conversationsIn(list, archived);
  }, [reloadList, reloadArchive]);
  const query = useSearchParams(), here = usePathname() === "/chat";
  const address = openChat(here ? query : null);
  const id = address.id ?? (address.fresh ? draftId : undefined);
  const jobs = React.useMemo(() => conversationsIn(data, archive), [data, archive]);
  const groups = React.useMemo(() => chatGroups(jobs, live, kept, id), [jobs, live, kept, id]);
  /** What is open, as its row shows it. The main chat and one without a message have none. */
  const row = id === undefined ? undefined : [...groups.pinned, ...groups.recent, ...groups.archived].find((chat) => chat.id === id);
  const open: OpenChat | null = here ? { id, fresh: address.fresh && !row } : null;
  // One whose first message did not go out has no row. While the lists load, an unknown one says nothing yet.
  const title = !id ? t("navChat") : row?.title ?? (open?.fresh || (data && archive) ? t("chatNew") : undefined);
  return { open, title, row, groups, jobs, loaded: !!data, failed: !data && !!error, reload, reloadArchive };
}
