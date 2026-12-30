"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";

import { useWorkbenchOrg } from "@/components/workbench-state";
import { chatHref, chatRows, newConversationId, openChat, type ChatMark, type LiveChat, type OpenChat } from "@/lib/conversations";
import { useLocale } from "@/lib/i18n";
import { orgResources, useOrgResource, type OrgResource } from "@/lib/org-data";
import type { JobList } from "@waka/protocol/api";

/** Stands in for the main chat, which has no ID, where the conversations on the page are told apart. */
export const MAIN_CHAT = "main";

type ChatWorkspace = {
  /** What this page knows of its conversations before the server's list does, by ID. */
  live: ReadonlyMap<string, LiveChat>;
  report: (id: string, change: Partial<LiveChat>) => void;
  /** The first message was not taken, so nobody wrote in this conversation yet. */
  retract: (id: string) => void;
  /** The conversations deleted here. */
  gone: ReadonlySet<string>;
  forget: (id: string) => void;
  /** The ID of the next new conversation. It stays until the first message, so an unsent draft is found again. */
  draftId: string;
  keepDraft: (id: string) => void;
  /** How the main chat stands while another conversation is open. */
  mainMark: ChatMark | null;
  setMainMark: (mark: ChatMark | null) => void;
  /** Opens a conversation on the chat page without a trip to the server. With `write` the cursor goes into its message box. */
  show: (chat: OpenChat, write?: boolean) => void;
  startNew: () => void;
  /** Counts the requests for the cursor. `takeFocus` gives it to the conversation it is meant for, once. */
  focus: number;
  takeFocus: (id: string) => boolean;
};

const ChatWorkspaceContext = React.createContext<ChatWorkspace | null>(null);

export function useChatWorkspace(): ChatWorkspace {
  const context = React.useContext(ChatWorkspaceContext);
  if (!context) throw new Error("useChatWorkspace must be used within ChatWorkspaceProvider.");
  return context;
}

type State = { orgId: string | null; draftId: string; live: ReadonlyMap<string, LiveChat>; gone: ReadonlySet<string>; mainMark: ChatMark | null };
const begin = (orgId: string | null): State => ({ orgId, draftId: newConversationId(), live: new Map(), gone: new Set(), mainMark: null });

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
  const keepDraft = React.useCallback((id: string) => setState((current) => current.draftId === id ? current : { ...current, draftId: id }), []);
  const setMainMark = React.useCallback((mainMark: ChatMark | null) => setState((current) => current.mainMark === mainMark ? current : { ...current, mainMark }), []);
  const show = React.useCallback((chat: OpenChat, write = false) => {
    if (write) {
      wanted.current = chat.id ?? MAIN_CHAT;
      setFocus((count) => count + 1);
    }
    const href = chatHref(chat);
    if (window.location.pathname + window.location.search !== href) window.history.pushState(null, "", href);
  }, []);
  const { draftId } = state;
  const startNew = React.useCallback(() => {
    const open = openChat(new URLSearchParams(window.location.search));
    show({ id: open.fresh && open.id || draftId, fresh: true }, true);
  }, [draftId, show]);
  const takeFocus = React.useCallback((id: string) => {
    if (wanted.current !== id) return false;
    wanted.current = null;
    return true;
  }, []);

  const value = React.useMemo<ChatWorkspace>(() => ({
    live: state.live, gone: state.gone, draftId: state.draftId, mainMark: state.mainMark,
    report, retract, forget, keepDraft, setMainMark, show, startNew, focus, takeFocus,
  }), [state, report, retract, forget, keepDraft, setMainMark, show, startNew, focus, takeFocus]);
  return <ChatWorkspaceContext.Provider value={value}>{children}</ChatWorkspaceContext.Provider>;
}

const works = (list: JobList | undefined) => [...list?.mine ?? [], ...list?.team ?? []].some(({ conversation, state }) => conversation && state === "working");

/** The conversation the address names and the list it belongs to. Reads the address, so it needs a Suspense boundary. */
export function useChats() {
  const { t } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const { live, draftId } = useChatWorkspace();
  const { data, error, reload, update } = useOrgResource(orgId ? orgResources.jobs(orgId) as OrgResource<unknown> as OrgResource<JobList> : null, {
    revalidateOnFocus: true, refreshInterval: (list) => works(list) ? 10_000 : 60_000,
  });
  const address = openChat(useSearchParams());
  const id = address.id ?? (address.fresh ? draftId : undefined);
  const jobs = [...data?.mine ?? [], ...data?.team ?? []];
  const listed = jobs.find((job) => job.id === id);
  const begun = id !== undefined && (live.get(id)?.title !== undefined || !!listed?.conversation);
  const open: OpenChat = { id, fresh: address.fresh && !begun };
  const rows = React.useMemo(() => chatRows(data, live, id), [data, live, id]);
  const title = !id ? t("chatMain") : open.fresh ? t("chatNew") : listed?.title ?? live.get(id)?.title;
  return { open, title, rows, jobs: data, failed: !data && !!error, reload, update };
}
