"use client";

import { reportReturnSurface } from "@/lib/analytics/access-flow";

import * as React from "react";
import Link from "next/link";
import { useChat } from "@chat-adapter/web/react";
import { APICallError, DefaultChatTransport, generateId, type UIMessage } from "ai";
import { toast } from "sonner";
import { ArrowUp, CalendarClock, Check, ChevronDown, CircleAlert, Paperclip, Square, WifiOff, X, type LucideIcon } from "lucide-react";
// Streamdown's word-by-word fade-in for the reply that is still streaming.
import "streamdown/styles.css";

import { Conversation, ConversationContent, ConversationScrollButton } from "@/components/ai-elements/conversation";
import { useStickToBottomContext } from "use-stick-to-bottom";
import { MessageResponse } from "@/components/ai-elements/message";
import { ChannelLogo } from "@/components/brand-icons";
import type { ChatHistory as WebHistory } from "@waka/protocol/api";
import { webBatchCard } from "@waka/protocol/batch-selection";
import { BatchApprovalChoices, ChatApprovalCard, ChatApprovalChoices } from "@/components/chat-approval-choices";
import { NextStepActions, NextStepSend, NextStepSuggestion, answeredMessage, useNextStep } from "@/components/chat-next-step";
import { ChatCopy } from "@/components/chat-reply-parts";
import { DocAccessCard } from "@/components/doc-access-card";
import { GoalPlanCard } from "@/components/goal-plan-card";
import { SkillSubmissionCard } from "@/components/skill-submission";
import { ChatSignInCard } from "@/components/chat-sign-in-card";
import { COMPOSER_FIELD_CLASSES, ComposerSkillMirror, UserMessageText } from "@/components/chat-skill-highlight";
import { ComposerModelPicker } from "@/components/composer-model-picker";
import { useModelSettings } from "@/components/model-picker";
import { PageLoadError } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { WakaMark } from "@/components/waka-mark";
import { CHAT_HEIGHT, ChatSkeleton, useChatColumn } from "@/components/workbench-loading";
import { ComposerAttachments, fileParts, UserAttachments, useChatAttachments } from "@/components/chat-attachments";
import { ChatQueue } from "@/components/chat-queue";
import { CHAT_UPLOAD_MAX_FILES } from "@waka/protocol/chat-upload-limits";
import {
  SEND_MODE_KEY, activeProgress, alternateSend, longPasteFile, nextQueued, preferredMode, queuedUser, restorePaste, withOpenCard, withSteers,
  type QueuedMessage, type SendMode,
} from "@/lib/web-chat-queue";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { useComposerRoom } from "@/hooks/use-composer-room";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { useNow } from "@/hooks/use-now";
import { useOnline } from "@/hooks/use-online";
import { trackProductEvent } from "@/lib/analytics/product-client";
import type { ChatAppId } from "@/lib/chat-apps";
import { momentLabel, pauses, timeLabel } from "@/lib/chat-times";
import { failedReply, type FailedReply } from "@/lib/failed-reply";
import { noteStopped, readStopped, stoppedLines } from "@/lib/stopped-replies";
import { reminderQuestion, reminderQuestionId } from "@/lib/reminder-question";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { jobTitle } from "@/lib/job-title";
import { keysElsewhere } from "@/lib/keys-elsewhere";
import { MODEL_USE_DEFAULT, composerTiers, modelDisplayName, type ComposerTier } from "@/lib/model-catalog";
import { modelCommandPrefix, parseModelCommand, type ModelCommand } from "@/lib/model-command";
import { orgResources, useOrgResource } from "@/lib/org-data";
import type { Locale } from "@/lib/locale";
import { ChatStarterButton } from "@/components/chat-starter-button";
import { featuredChatStarters, showcaseForSkill, skillCommandText } from "@/lib/skill-showcase";
import { useDemo } from "@/lib/state";
import { useSkillsList } from "@/lib/use-skills";
import { cn } from "@/lib/utils";
import {
  MAX_REPLY_WAIT_MS,
  WEB_CHAT_INTRO,
  answeredElsewhere,
  continuesElsewhere,
  answersPrompt,
  asksEveryone,
  canRestoreDraft,
  clickMessage,
  stopWebSend,
  parseApprovalCardContent,
  parseChatSignIn,
  parseClickMessage,
  resolveChatMessagePrompt,
  scheduledReply,
  splitLeadingSkillCommand,
  webReplyPrefix,
  withAsides,
  withoutNarration,
  conversationEnd,
  docAccessMessage,
  isPostedCard,
  loadContinuedRun,
  promptInteraction,
  skillReviewId,
  withoutPromptAnswers,
  workingBrowser,
  type ChatPromptOption,
  type PromptHistoryEntry,
  type ResolvedMessagePrompt,
} from "@waka/protocol/web-chat";

/** The Eve web channel (apps/web/agent/channels/web.ts): POST streams a reply, GET returns the thread's history. */
const CHAT_API = "/eve/v1/web";
/** How often an open, visible chat page rereads the history for scheduled results that arrived in the background. */
const HISTORY_REFRESH_MS = 30_000;
const PENDING_REFRESH_MS = 5_000;
/** The height of a message box with one line, and a little more. */
const ONE_LINE = 40;
/** A message that the server has not taken by then says that it is still on its way. */
const SENDING_MS = 1_000;
/** How many times, a second apart, the page rereads a history that lacks the reply it just streamed. */
const REPLY_SAVE_READS = 5;

/** `started`: Waka is known to have begun on it, in this page's own stream or as history reports, so it was never unsent. */
type InterruptedSend = {
  steer?: boolean; user: UIMessage; priorId?: string; since: number; confirmed: boolean; started?: "here" | "elsewhere";
};
type ChatHistory = {
  openCard?: WebHistory["openCard"];
  messages: UIMessage[]; running?: { messageId: string; elapsedMs: number }; pending?: string[]; handled?: string[];
  /** The goal this conversation started, on a page about a goal. */
  goalId?: string;
};

/** What a page of its own gives the chat, such as a goal's. Without one it is the member's main chat. */
export type ChatPlace = {
  /** The conversation's address, as the goal gives it to this member. */
  conversation: string;
  loading: React.ReactNode;
  failed: (retry: () => void) => React.ReactNode;
  historyInterval?: number;
  onHistory?: (history: { goalId?: string }) => void;
  onSend?: (kind: "message" | "answer") => "reschedule" | void;
  /** The server refused a click or a message, or no longer has this conversation for the member. Reads again what the page shows about it. */
  onRefused: (click?: boolean) => Promise<unknown>;
  /** An approval is open, so a message asks for a change to it. */
  placeholder: (approval: boolean) => string;
  /** Someone else approves here. This member can write and answer what is asked of everyone. */
  guest?: boolean;
  /** Someone else than the one who approves wrote this. */
  colleague: (message: UIMessage) => boolean;
  /** Why nothing can be sent now, in place of the message box. */
  closed?: string | null;
  /** Docked in a side panel, so its composer does not move page-level bottom toasts over the panel. */
  docked?: boolean;
  /** Lays the conversation out. Defined outside any component, so its state lives as long as the conversation. */
  Layout: React.ComponentType<ChatParts>;
};

/** What the chat page gives a conversation that keeps its place there while others show. */
export type ChatPane = {
  /** It is the one that shows. */
  active: boolean;
  /** Nobody wrote in it yet, so the server does not know it. */
  fresh: boolean;
  title?: string;
  /** It may keep a connection open for the reply that is being written. */
  streams: boolean;
  /** Changes whenever the cursor may be wanted here. `takeFocus` tells whether it is, and `busy` that the member types elsewhere. */
  focus: number;
  takeFocus: (busy: boolean) => boolean;
  /** Waka works here, or something unsent is held here. */
  onActivity: (activity: { running: boolean; held: boolean }) => void;
  /** A message goes out. The first one comes with the title it gives the conversation. */
  onSend: (title?: string) => void;
  /** The first message was not taken. True when the conversation is still to begin. */
  onRefused: () => Promise<boolean>;
  /** The server has the reply to what was sent here, or no longer has the conversation. */
  onSettled: () => void;
  /** The member sees these messages of the history. */
  onRead: (messages: UIMessage[]) => void;
  /** Goes to the main chat. */
  onLeave: () => void;
};

/** The conversation's state and controls, for a place to lay out. */
export type ChatParts = {
  messages: UIMessage[];
  /** What each message asks, at the same index. */
  prompts: (ResolvedMessagePrompt | null)[];
  /** A colleague wrote this message under something that is not theirs to answer. */
  aside: (index: number) => boolean;
  /** Waka works on something and has shown nothing yet. */
  waiting: boolean;
  progress?: string;
  /** Waka went on without a stream to this page. */
  pending: boolean;
  /** The reply that is being written. */
  writing?: string;
  /** The last message was not sent. */
  failed: boolean;
  /** A message that is still on its way after a moment, by its ID. */
  sending?: string;
  /** The messages whose reply the member stopped, by ID. */
  stopped: ReadonlySet<string>;
  /** The card whose answer did not arrive, by the ID of its message. */
  unanswered: string | null;
  /** The reply that failed and can be asked for once more, by its ID. */
  failedLast?: string;
  askAgain: () => void;
  /** The cloud browser Waka works in right now. */
  browser?: string;
  drop: Pick<React.ComponentProps<"div">, "onDragEnter" | "onDragOver" | "onDragLeave" | "onDrop">;
  dropping: React.ReactNode;
  composer: React.ReactNode;
  /** The files of the message that is being written, and whether one of them holds it back. */
  attached: React.ReactNode;
  blocked: boolean;
  draft: string;
  setDraft: (text: string) => void;
  send: () => void;
  choose: (messageId: string, option: ChatPromptOption) => void;
  /** Marks where a reply or a card stands, so its first view is counted. */
  track: (messageId: string) => (node: HTMLDivElement | null) => void;
  /** What a person wrote, with its files. */
  bubble: (message: UIMessage) => React.ReactNode;
};

/** The message Waka is working on without a stream to this page: after a reload, in another tab or on another device. */
function runningSend({ messages, running }: ChatHistory): InterruptedSend[] {
  if (!running) return [];
  // History leaves out only the introduction's hidden message.
  const user = messages.find(message => message.id === running.messageId) ??
    { id: running.messageId, role: "user", parts: [{ type: "text", text: WEB_CHAT_INTRO }] };
  return [{ user, since: Date.now() - running.elapsedMs, confirmed: true, started: "elsewhere" }];
}

/** The slash commands this member can use. The chat page and its conversation share one request and its cached result. */
function useSkillCommands(orgId: string | null) {
  const { data, reload } = useOrgResource(orgId ? orgResources.skillCommands(orgId) : null);
  const names = React.useMemo(() => (Array.isArray(data?.names) ? data.names as string[] : []), [data]);
  return { names, usage: data?.usage === true, reload };
}

/** The server takes no message here now, or none from this member anymore. */
const refusal = (error: unknown) => APICallError.isInstance(error) && (error.statusCode === 409 || error.statusCode === 404);

/** The history of a conversation. The main chat has no name: the server knows it from the member and team. `unseen`: the member is not looking, so it stays unread. */
export function historyUrl(conversation: string | undefined, watch: string[] = [], unseen = false) {
  const query = new URLSearchParams(conversation ? { conversation } : {});
  for (const id of watch) query.append("watch", id);
  if (unseen) query.set("unread", "1");
  return query.size ? `${CHAT_API}?${query}` : CHAT_API;
}

/**
 * Chat with the team's Waka in the browser. The server picks the conversation from the signed-in member and team: their main
 * chat, or the one about a job of theirs. Give each job its own `key`.
 */
export function ChatView({ chatApps, jobId, place, pane }: { chatApps: ChatAppId[]; jobId?: string; place?: ChatPlace; pane?: ChatPane }) {
  const { t } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const [attempt, setAttempt] = React.useState(0);
  // Hidden, it is as it was when it last showed.
  const [fresh, setFresh] = React.useState(!!pane?.fresh);
  if (pane?.active && pane.fresh !== fresh) setFresh(pane.fresh);
  const [begun, setBegun] = React.useState(false);
  /** Written here, it has nothing to load. One that turns out to have begun elsewhere has. */
  const own = fresh || begun;
  const [history, setHistory] = React.useState<{ orgId: string; messages: UIMessage[]; openCard?: WebHistory["openCard"]; running: InterruptedSend[]; read?: number } | "error" | "gone" | null>(
    () => own && orgId ? { orgId, messages: [], running: [] } : null);
  // Load the commands together with the history, so commands in past messages are highlighted as they appear.
  useSkillCommands(orgId);
  const conversation = place?.conversation ?? jobId;
  const read = React.useEffectEvent((body: ChatHistory) => { place?.onHistory?.(body); pane?.onRead(body.messages); });
  const gone = React.useEffectEvent(() => place?.onRefused());

  React.useEffect(() => {
    if (!orgId || own) return;
    let live = true;
    const load = async () => {
      const response = await fetch(historyUrl(conversation), { cache: "no-store" });
      if (response.status === 404) await gone();
      if (response.status === 404 && jobId) return live && setHistory("gone");
      if (!response.ok) throw new Error(String(response.status));
      const body = await response.json() as ChatHistory;
      if (!live) return;
      read(body);
      setHistory({ orgId, messages: body.messages, openCard: body.openCard, running: runningSend(body), read: Date.now() });
    };
    load().catch(() => live && setHistory("error"));
    return () => {
      live = false;
    };
  }, [orgId, conversation, jobId, attempt, own]);

  if (history === "error") {
    const retry = () => { setHistory(null); setAttempt((n) => n + 1); };
    if (place) return place.failed(retry);
    return <div className="mx-auto w-full max-w-[784px] px-4 pt-8 sm:px-8"><PageLoadError message={t("chatLoadError")} onRetry={retry} /></div>;
  }
  if (history === "gone") {
    return (
      <div className={cn("flex flex-col items-center justify-center gap-4 text-center", CHAT_HEIGHT)}>
        <p role="status" className="text-lg font-medium text-foreground">{t("chatGone")}</p>
        <Button type="button" variant="outline" onClick={pane?.onLeave}>{t("chatMain")}</Button>
      </div>
    );
  }
  if (!orgId || history?.orgId !== orgId) return place ? place.loading : <ChatSkeleton />;
  // A team switch starts the other team's conversation, and on the chat page so does one that began elsewhere.
  return <ChatConversation key={pane ? `${orgId}:${history.read ?? ""}` : orgId} initialMessages={history.messages} initialCard={history.openCard} initialRunning={history.running} chatApps={chatApps} jobId={jobId} place={place}
    pane={pane && { ...pane, onSend: (title) => { if (title) setBegun(true); pane.onSend(title); } }} />;
}

function ChatConversation({ initialMessages, initialCard, initialRunning, chatApps, jobId, place, pane }: {
  initialMessages: UIMessage[]; initialCard?: WebHistory["openCard"]; initialRunning: InterruptedSend[]; chatApps: ChatAppId[]; jobId?: string; place?: ChatPlace; pane?: ChatPane;
}) {
  const conversation = place?.conversation ?? jobId;
  const [openCard, setOpenCard] = React.useState(initialCard);
  const thread = conversation ?? "chat";
  const main = !place;
  const active = pane?.active ?? true;
  /** Someone wrote here, and the server is known to have it. Until then a message says that it begins the conversation. */
  const [begun, setBegun] = React.useState(!pane?.fresh);
  const [saved, setSaved] = React.useState(!pane?.fresh);
  const [deleted, setDeleted] = React.useState(false);
  /** Something was sent whose reply the list does not know yet. */
  const unlisted = React.useRef(false);
  const mounted = React.useRef(false);
  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  /** Its stream was given up here, and the history tells the rest. */
  const detached = React.useRef(false);
  const column = useChatColumn();
  const { t, locale } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const [nextStepSend] = React.useState(() => new NextStepSend());
  const clearNextStepRef = React.useRef<(() => void) | null>(null);
  function confirmNextStep(id: string) {
    const edited = nextStepSend.confirm(id);
    if (edited !== undefined) trackProductEvent("waka_next_step", { org_id: orgId, action: "sent", edited, client: "web", place: jobId ? "job" : "chat" });
  }
  const [draft, setDraft] = React.useState(() =>
    typeof window !== "undefined" && !place ? new URLSearchParams(window.location.search).get("prompt") ?? "" : "",
  );
  const [runId, setRunId] = React.useState(() =>
    typeof window !== "undefined" && !place ? new URLSearchParams(window.location.search).get("run") : null,
  );
  /** The model of the next message. Each send puts it back. */
  const [tier, setTier] = React.useState<ComposerTier>("balanced");
  const { state: skillsState } = useSkillsList();
  const [promptHistory, setPromptHistory] = React.useState<Record<string, PromptHistoryEntry>>({});
  const submittingOptionRef = React.useRef(false);
  const [mode, setMode] = React.useState<SendMode>(preferredMode);
  const [queue, setQueue] = React.useState<QueuedMessage[]>([]);
  const [paused, setPaused] = React.useState(false);
  const [steers, setSteers] = React.useState<UIMessage[]>([]);
  const steerControllers = React.useRef(new Set<AbortController>());
  React.useEffect(() => {
    const controllers = steerControllers.current;
    return () => { for (const controller of controllers) controller.abort(); };
  }, []);
  const [interrupted, setInterrupted] = React.useState<InterruptedSend[]>(initialRunning);
  const pending = interrupted.find(send => send.confirmed);
  const [introReply, setIntroReply] = React.useState<string | null>(null);
  const [seenStarters] = React.useState(() => new Set<string>());
  const [rejected, setRejected] = React.useState<UIMessage[]>([]);
  const [sendFailed, setSendFailed] = React.useState(false);
  const online = useOnline();
  /** A message was held back because there is no network. */
  const [heldOffline, setHeldOffline] = React.useState(false);
  if (online && heldOffline) setHeldOffline(false);
  /** The card each click was on, by the ID of the click, and the one whose answer did not arrive. */
  const clicked = React.useRef(new Map<string, string>());
  const [unanswered, setUnanswered] = React.useState<string | null>(null);
  const [stopped, setStopped] = React.useState<ReadonlySet<string>>(() => new Set(typeof window === "undefined" ? [] : readStopped()));
  const timedOut = React.useRef(false);
  /** The message whose whole reply was just streamed. The server saves that reply a moment later. */
  const replied = React.useRef<string | null>(null);
  const approvalFollowUp = React.useRef<string | null>(null);
  const refused = React.useRef(false);
  const [request, setRequest] = React.useState<{ id: string; started: number; reply?: string } | null>(null);
  const seenReply = React.useRef<string | null>(null);
  const seenApproval = React.useRef(new Set<string>());
  const [stopping, setStopping] = React.useState(false);
  const [stopFailed, setStopFailed] = React.useState(false);
  const { messages, setMessages, sendMessage, status, stop, error } = useChat({
    api: CHAT_API,
    threadId: thread,
    messages: initialMessages,
    onError: error => {
      timedOut.current = error.name === "TimeoutError" || (APICallError.isInstance(error) && error.statusCode === 504);
      refused.current = refusal(error);
    },
    onFinish: ({ messages: sent, isAbort, isDisconnect, isError }) => {
      submittingOptionRef.current = false;
      const timeout = timedOut.current;
      timedOut.current = false;
      const refusedNow = refused.current;
      refused.current = false;
      const index = sent.findLastIndex(message => message.role === "user");
      const user = sent[index];
      const answered = sent.at(-1)?.role === "assistant" && !!textOf(sent.at(-1)!);
      if (user && answered) confirmNextStep(user.id);
      // The conversation left the page, or its connection went to another one.
      if (pane && !mounted.current) return;
      if (detached.current) {
        detached.current = false;
        return;
      }
      if (isAbort || isError || isDisconnect) setPaused(true);
      if (answered) setSaved(true);
      if (isAbort || !user) return;
      // A colleague can have written between the card and the click on it.
      const priorId = sent.slice(0, index).findLast(message => message.role === "assistant")?.id;
      const last = sent.at(-1);
      if (last?.role === "assistant" && textOf(last)) {
        setRequest(current => current?.id === user.id ? { ...current, reply: last.id } : current);
      }
      if (place && refusedNow) {
        refuse(user, priorId, last?.role === "assistant" ? last.id : undefined);
        return;
      }
      if (isError && !isDisconnect && !timeout) {
        if (last?.role === "assistant" && textOf(last)) setSendFailed(true);
        else rejectSend(user, priorId, last?.role === "assistant" ? last.id : undefined);
        return;
      }
      if (last?.role === "assistant" && textOf(last)) {
        // A stream that was cut leaves its text open, even when the connection closed without an error.
        // A task part closes the acknowledgment's text even while the tool is still running.
        const cut = !!activeProgress(last) || last.parts.findLast(part => part.type === "text")?.state === "streaming";
        if (!cut && !isError && !isDisconnect) replied.current = user.id;
        if (cut) setInterrupted(current => [...current, { user, priorId, since: Date.now(), confirmed: true, started: "here" }]);
        else if (!isError && !isDisconnect && user.parts.some(isIntro)) setIntroReply(last.id);
        return;
      }
      // A clean EOF can race admission. Confirm the exact delivery before showing a background wait.
      setInterrupted(current => [...current, { user, priorId, since: Date.now(), confirmed: false }]);
    },
  });

  function takeBack(user: UIMessage, priorId?: string, emptyReplyId?: string) {
    const card = clicked.current.get(user.id) ?? priorId;
    if (card) setPromptHistory(prev => card in prev ? { ...prev, [card]: { selectedLabel: null } } : prev);
    setMessages(current => current.filter(message => message.id !== user.id && message.id !== emptyReplyId));
  }

  /** The place takes no click or message now. It goes back once the page knows why, so a card does not open again in between. */
  function refuse(user: UIMessage, priorId?: string, emptyReplyId?: string) {
    void place!.onRefused(isAnswer(user)).finally(() => {
      takeBack(user, priorId, emptyReplyId);
      if (!isAnswer(user)) keepUnsent(user);
    });
  }

  function keepUnsent(user: UIMessage) {
    setRejected(current => current.some(item => item.id === user.id) ? current : [...current, user]);
  }

  function rejectSend(user: UIMessage, priorId?: string, emptyReplyId?: string) {
    setPaused(true);
    if (user.parts.some(isIntro)) return;
    trackProductEvent("waka_message_send_failed", { org_id: orgId, channel: "web", reason: "admission_unconfirmed" });
    takeBack(user, priorId, emptyReplyId);
    // The card says it itself, beside its buttons.
    if (isAnswer(user)) return setUnanswered(clicked.current.get(user.id) ?? priorId ?? null);
    setSendFailed(true);
    if (!saved && !messages.some(message => message.role === "user" && message.id !== user.id)) {
      void pane?.onRefused().then(fresh => { if (fresh && mounted.current) setBegun(false); });
    }
    if (canRestore.current) restoreDraft(user);
    else keepUnsent(user);
  }

  function restoreDraft(user: UIMessage) {
    // Reserve the composer synchronously when several interrupted sends settle together.
    canRestore.current = false;
    nextStepSend.restore(user.id);
    setDraft(textOf(user));
    // An answer goes out without the run, which is still attached.
    const { run, modelTier } = (user.metadata ?? {}) as Pick<QueuedMessage, "run" | "modelTier">;
    if (run) setRunId(run);
    setTier(modelTier ?? "balanced");
    attachments.restore(fileParts(user));
    setRejected(current => current.filter(item => item.id !== user.id));
  }

  const attachments = useChatAttachments(orgId);
  const emptyDraft = canRestoreDraft(draft, attachments.items.length, attachments.skipped);
  const canRestore = React.useRef(emptyDraft);
  React.useLayoutEffect(() => { canRestore.current = emptyDraft; });
  const filePicker = React.useRef<HTMLInputElement>(null);
  const dragDepth = React.useRef(0);
  const [dragging, setDragging] = React.useState(false);
  const input = React.useRef<HTMLTextAreaElement>(null);
  const mirror = React.useRef<HTMLDivElement>(null);
  const [dismissed, setDismissed] = React.useState(false);
  /** The suggestion the arrow keys went to. Until then it is the first one. */
  const [moved, setSelected] = React.useState<number | null>(null);
  const [caret, setCaret] = React.useState<number | null>(null);
  const prefix = !dismissed && caret !== null ? modelCommandPrefix(draft, caret) : null;
  const { settings } = useModelSettings(orgId, !!prefix);
  const commands: ModelCommand[] = !settings?.multiModelEnabled || settings.paidModelsLocked ? []
    : settings.deepModel === MODEL_USE_DEFAULT ? ["fast"] : ["fast", "deep"];
  const tiers = composerTiers(settings);
  const modelMatches = prefix?.commands.filter(command => commands.includes(command)) ?? [];
  const completing = !dismissed && /^\/[a-z0-9_-]*$/.test(draft);
  const { names, usage, reload: reloadCommands } = useSkillCommands(orgId);
  // Skills can change while chat is open, so refresh whenever slash autocomplete opens.
  React.useEffect(() => {
    if (completing) void reloadCommands();
  }, [completing, reloadCommands]);
  const knownSkills = React.useMemo(() => new Set(names), [names]);
  const skillCommand = React.useMemo(() => splitLeadingSkillCommand(draft, knownSkills), [draft, knownSkills]);
  const modelCommand = parseModelCommand(draft);
  const showMirror = !!skillCommand || (!!modelCommand && commands.includes(modelCommand));
  const syncMirror = React.useCallback(() => {
    const textarea = input.current;
    const backdrop = mirror.current;
    if (!textarea || !backdrop) return;
    backdrop.scrollTop = textarea.scrollTop;
    backdrop.scrollLeft = textarea.scrollLeft;
    const scrollbarWidth = Math.max(0, textarea.offsetWidth - textarea.clientWidth);
    backdrop.style.right = `${scrollbarWidth}px`;
  }, []);
  React.useLayoutEffect(() => {
    if (!showMirror) return;
    syncMirror();
    const textarea = input.current;
    if (!textarea || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncMirror);
    observer.observe(textarea);
    return () => observer.disconnect();
  }, [draft, showMirror, syncMirror]);
  const matches = !active ? [] : completing ? names.filter((name) => name.startsWith(draft.slice(1))) : modelMatches;
  // What is written out in full needs no completing: Enter sends it.
  const selected = moved ?? (completing && names.includes(draft.slice(1)) ? -1 : 0);
  function complete(name: string) {
    if (prefix && (name === "fast" || name === "deep")) {
      const token = `!${name} `;
      const position = prefix.start + token.length;
      setDraft(draft.slice(0, prefix.start) + token + draft.slice(prefix.end).replace(/^ /, ""));
      setCaret(null);
      setSelected(null);
      input.current?.focus();
      requestAnimationFrame(() => input.current?.setSelectionRange(position, position));
      trackProductEvent("waka_model_command", { org_id: orgId, command: name, stage: "selected" });
      return;
    }
    if (name === "usage" && usage) trackProductEvent("waka_usage_command_selected", { org_id: orgId });
    else trackProductEvent("waka_skill_selected", { origin: "composer", org_id: orgId });
    setDraft(`/${name} `);
    setSelected(null);
    input.current?.focus();
  }
  const streaming = status === "submitted" || status === "streaming";
  const busy = streaming || stopping || steers.length > 0;
  const running = busy || !!pending;
  const last = messages.at(-1);
  const elsewhere = last?.role === "assistant" && answeredElsewhere(textOf(last));
  useHistoryRefresh(conversation, place?.historyInterval, messages, streaming, interrupted, elsewhere, replied, approvalFollowUp, () => {
    void place?.onRefused();
    if (!jobId || !saved) return;
    setDeleted(true);
    pane?.onSettled();
  }, (history) => {
    if (history) place?.onHistory?.(history);
    if (history && pane) {
      if (active) pane.onRead(history.messages);
      if (!saved) setSaved(true);
      if (unlisted.current && !history.running && !history.pending?.length) {
        unlisted.current = false;
        pane.onSettled();
      }
    }
    if (history && !streaming) {
      setOpenCard(history.openCard);
      const known = new Map(messages.map(message => [message.id, textOf(message)])), read = new Map(history.messages.map(message => [message.id, message]));
      if (history.messages.some(message => known.get(message.id) !== textOf(message))) setMessages(history.messages);
      // What was just sent has no time yet, and the history knows it. A reply that was cut off is not in there and stays.
      else if (messages.some(message => !timeOf(message) && timeOf(read.get(message.id)))) setMessages(messages.map(message => read.get(message.id) ?? message));
    }
    const next: InterruptedSend[] = [];
    for (const send of interrupted.length || !history ? interrupted : runningSend(history)) {
      // Keep the optimistic bubble until the main SDK stream can be replaced by history.
      if (send.steer && streaming) {
        next.push(send);
        continue;
      }
      const id = send.user.id;
      const active = history?.running?.messageId === id;
      // A card the turn showed before it went on is not its reply.
      const recovered = !active && !history?.pending?.includes(id) && history?.messages.some(message => message.role === "assistant" && message.id.startsWith(webReplyPrefix(id)) && textOf(message));
      if (recovered || active || history?.pending?.includes(id) || history?.handled?.includes(id)) confirmNextStep(id);
      if (recovered) {
        if (!send.steer && !send.user.parts.some(isIntro)) trackProductEvent("waka_reply_stream_recovered", {
          // eslint-disable-next-line react-hooks/purity -- runs when history arrives, never during render
          org_id: orgId, recovery_method: send.started === "elsewhere" ? "return" : "history", delay_ms: Date.now() - send.since,
        });
        continue;
      }
      if (history?.handled?.includes(id)) continue;
      if (active || history?.pending?.includes(id)) {
        next.push(send.confirmed ? send : { ...send, confirmed: true });
        // eslint-disable-next-line react-hooks/purity -- runs when history arrives, never during render
      } else if ((!history && send.confirmed) || Date.now() - send.since < PENDING_REFRESH_MS) {
        next.push(send);
      } else if (!send.started) {
        rejectSend(send.user, send.priorId);
      }
    }
    if (next.length !== interrupted.length || next.some((send, i) => send !== interrupted[i])) setInterrupted(next);
  }, { begun, active, listed: !!jobId || !active });
  React.useEffect(() => {
    if (!interrupted.length) return;
    const deadline = interrupted[0]!.since + MAX_REPLY_WAIT_MS;
    const timer = window.setTimeout(() =>
      setInterrupted(current => current.filter(send => send.since + MAX_REPLY_WAIT_MS > Date.now())), Math.max(0, deadline - Date.now()));
    return () => window.clearTimeout(timer);
  }, [interrupted]);
  /** The server answers at once when it takes a message, so until then the message is on its way. */
  const onItsWay = status === "submitted" ? messages.findLast(message => message.role === "user")?.id : interrupted.find(send => !send.confirmed && !send.started)?.user.id;
  const [late, setLate] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!onItsWay) return;
    const timer = window.setTimeout(() => setLate(onItsWay), SENDING_MS);
    return () => window.clearTimeout(timer);
  }, [onItsWay]);
  const sending = onItsWay && late === onItsWay ? onItsWay : undefined;
  /** The member stopped it, and the server is still winding it down. There is nothing left to wait for or to stop. */
  const ending = !!pending && stopped.has(pending.user.id);
  const working = (!!pending && !ending) || (!sending && (streaming || steers.length > 0) && (last?.role !== "assistant" || !textOf(last)));
  const progress = streaming && last?.role === "assistant" ? activeProgress(last) : undefined;
  const browser = streaming && last?.role === "assistant" ? workingBrowser(rawText(last)) : undefined;
  const visible = React.useMemo(
    () => withSteers(withOpenCard(messages, openCard), [...interrupted.filter(item => item.steer).map(item => item.user), ...steers])
      .filter((message) => (textOf(message) || (message.role === "user" && fileParts(message).length)) &&
      !(message.role === "user" && message.parts.some(isIntro))),
    [messages, steers, interrupted, openCard],
  );
  const colleague = place?.colleague;
  const visibleItems = React.useMemo(
    () => withAsides(visible.map((message) => ({ id: message.id, role: message.role, text: textOf(message), superseded: (message.metadata as { superseded?: boolean } | undefined)?.superseded, colleague: !!colleague?.(message) }))),
    [visible, colleague],
  );
  const hasUserTurn = visible.some((message) => message.role === "user");
  const skillsData = skillsState.status === "ready" ? skillsState.data : null;
  /** What each command does, for the suggestions. */
  const about = React.useMemo(() => new Map([
    ["aisa", t("chatCommandAisa")], ["skill-creator", t("chatCommandSkill")], ["site-with-login", t("chatCommandSite")],
    ...(skillsData?.managed ?? []).map((skill): [string, string] => [skill.name, showcaseForSkill({ ...skill, source: "managed", filesCount: skill.files.length }, locale).tagline]),
    ...(skillsData?.skills ?? []).filter(({ enabled }) => enabled).map((skill): [string, string] => [skill.name, skill.description]),
  ]), [skillsData, locale, t]);
  // A skill or a request that waits for this person needs the room.
  const starters = place || jobId || hasUserTurn || !skillsData || visibleItems.some((item) => isPostedCard(item.text))
    ? []
    : featuredChatStarters(skillsData.managed, skillsData.skills, locale, 4);

  const setKey = JSON.stringify(starters.map(card => [card.source, card.name]));
  const introReported = React.useRef(false);
  React.useEffect(() => {
    if (!introReply || introReported.current || !visible.some(message => message.id === introReply)) return;
    introReported.current = true;
    trackProductEvent("waka_intro_rendered", { org_id: orgId, surface: "chat" });
  }, [introReply, visible, orgId]);

  // Clean `?prompt=` and `?run=` from the URL and focus the composer after arriving from /skills or a stopped run.
  React.useEffect(() => {
    if (!main) return;
    const url = new URL(window.location.href);
    reportReturnSurface(url.pathname + url.search, orgId);
    if (!url.searchParams.has("prompt") && !url.searchParams.has("run")) return;
    url.searchParams.delete("prompt");
    url.searchParams.delete("run");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    if (!keysElsewhere(input.current)) input.current?.focus();
  }, [orgId, main]);

  // A conversation with nothing but cards that Waka posted by itself asks Waka to introduce itself; the server answers this at most once per conversation.
  // Sent after mount, so a mount React throws away (Strict Mode) never starts a request that gets cut off.
  const empty = !conversation && initialMessages.every((message) => isPostedCard(textOf(message)));
  // Between mount and the introduction request, Waka already looks busy rather than the page looking empty.
  const waiting = working || (empty && messages.length === 0 && !error);
  const resolvedPrompts = React.useMemo(
    () =>
      visibleItems.map((_, index) =>
        resolveChatMessagePrompt({ messages: visibleItems, index, busy, waiting, promptHistory }),
      ),
    [visibleItems, busy, waiting, promptHistory],
  );
  const lastIndex = conversationEnd(visibleItems);
  const replyElement = React.useRef<HTMLDivElement>(null);
  const approvalElement = React.useRef<HTMLDivElement>(null);
  // Only a reply linked to our send, or the live bubble following that exact user message.
  const liveUser = messages.findLast(message => message.role === "user");
  const replyId = request && (visible.find(message => message.role === "assistant" && message.id.startsWith(webReplyPrefix(request.id)))?.id ??
    (streaming && liveUser?.id === request.id && last?.role === "assistant" ? last.id :
      request.reply ?? null));
  React.useEffect(() => {
    const element = replyElement.current?.querySelector("p, pre, li, table, h1, h2, h3, fieldset, [role=group]") ?? replyElement.current;
    if (!element || !request || !replyId || seenReply.current === request.id) return;
    return whenVisible(element, () => {
      if (seenReply.current === request.id) return;
      seenReply.current = request.id;
      trackProductEvent("waka_reply_first_visible", {
        org_id: orgId, elapsed_ms: Math.round(performance.now() - request.started), streaming, reply_kind: "text",
      });
    });
  }, [orgId, request, replyId, streaming]);

  // Bringing a card back for clicks must not change which typed words count as a choice.
  const activePromptId = lastIndex >= 0 && visibleItems[lastIndex]!.id !== openCard?.id && resolvedPrompts[lastIndex] && !resolvedPrompts[lastIndex].disabled && (!place?.guest || asksEveryone(visibleItems[lastIndex]!))
    ? visibleItems[lastIndex]!.id
    : null;
  // The history gives a card that was just streamed another ID, which can happen between the click and its failure.
  const unansweredCard = unanswered && !visibleItems.some(({ id }) => id === unanswered) ? activePromptId : unanswered;
  const approvalId = place?.guest ? null : visibleItems[resolvedPrompts.findLastIndex(item => item && !item.disabled && item.prompt.kind === "approval")]?.id ?? null;
  React.useEffect(() => {
    const card = approvalElement.current?.querySelector("[data-slot=chat-approval-card], [data-slot=chat-batch-approval], [data-slot=goal-plan-card], [role=group]");
    if (!card || !approvalId || seenApproval.current.has(approvalId)) return;
    return whenVisible(card, () => {
      seenApproval.current.add(approvalId);
      trackProductEvent("waka_approval_presented", { org_id: orgId, channel: "web", delivery_evidence: "viewport" });
    });
  }, [orgId, approvalId]);
  React.useEffect(() => {
    if (!busy) submittingOptionRef.current = false;
  }, [busy]);
  const askedIntro = React.useRef(false);
  React.useEffect(() => {
    if (!empty || askedIntro.current) return;
    const timer = window.setTimeout(() => {
      askedIntro.current = true;
      void sendMessage({ text: WEB_CHAT_INTRO });
    });
    return () => window.clearTimeout(timer);
  }, [empty, sendMessage]);

  // useChat owns the live assistant bubble. A second SDK transport consumes its own
  // stream without replacing that bubble. Eve stores the shared reply once in history.
  async function steer(user: UIMessage) {
    const controller = new AbortController();
    steerControllers.current.add(controller);
    setSteers(current => [...current, user]);
    try {
      const stream = await new DefaultChatTransport({ api: CHAT_API }).sendMessages({
        trigger: "submit-message", chatId: thread, messageId: undefined, messages: [user], abortSignal: controller.signal,
      });
      const reader = stream.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.type === "error") {
          rejectSend(user);
          return;
        }
      }
    } catch (error) {
      if (APICallError.isInstance(error) && error.statusCode !== 504) {
        if (place && refusal(error)) refuse(user);
        else rejectSend(user);
        return;
      }
      // A disconnect can follow admission. Reconcile the exact receipt without replaying.
    } finally {
      steerControllers.current.delete(controller);
      setSteers(current => current.filter(item => item.id !== user.id));
    }
    if (!controller.signal.aborted) {
      setInterrupted(current => [...current, { user, steer: true, since: Date.now(), confirmed: false }]);
    }
  }

  /** When a message went out, until the history says it. */
  const [sentAt, setSentAt] = React.useState<Readonly<Record<string, string>>>({});
  const noteSent = (id: string) => setSentAt(current => ({ ...current, [id]: new Date().toISOString() }));

  function submit(message: UIMessage) {
    setOpenCard(undefined);
    const user = jobId && !saved ? { ...message, metadata: { ...message.metadata as object, job: {} } } : message;
    setSendFailed(false);
    setStopFailed(false);
    setUnanswered(null);
    setBegun(true);
    noteSent(user.id);
    unlisted.current = true;
    pane?.onSend(begun ? undefined : jobTitle(textOf(user), fileParts(user)[0]?.filename));
    if (streaming || steers.length) void steer(user);
    else {
      // eslint-disable-next-line react-hooks/purity -- runs on send, never during render
      setRequest({ id: user.id, started: performance.now() });
      approvalFollowUp.current = activePromptId && activePromptId === approvalId ? user.id : null;
      void sendMessage(user);
    }
  }

  const next = nextQueued(queue, { busy, pending: interrupted.length > 0, activePromptId, paused: paused || sendFailed || !!error || !online });
  const flush = React.useEffectEvent((item: QueuedMessage) => {
    if (item !== next) return;
    setQueue(current => current.slice(1));
    trackProductEvent("waka_composer_action", { org_id: orgId, action: "flush" });
    submit(queuedUser(item));
  });
  React.useEffect(() => {
    if (!next) return;
    const timer = window.setTimeout(() => flush(next));
    return () => window.clearTimeout(timer);
  }, [next]);

  function send(alternate = false) {
    const text = draft.trim();
    const files = attachments.files;
    if ((!text && !files.length) || stopping || attachments.blocked || (running && activePromptId)) return;
    // The browser would keep trying for a while and then give up. What was written stays in the box.
    if (!navigator.onLine) return setHeldOffline(true);
    const options = activePromptId && !files.length ? resolvedPrompts[lastIndex]?.prompt.options : undefined;
    const choice = (options?.[1]?.budget || options?.[1]?.always) && options.find(option => text === String(option.index) || text === option.label);
    // A typed "Approve" starts a goal like the button on its card, with the cap that stands there.
    if (activePromptId && !files.length && resolvedPrompts[lastIndex]!.prompt.goal && answersPrompt(text, resolvedPrompts[lastIndex]!.prompt.options.slice(0, 1))) {
      setDraft("");
      return (input.current?.closest("[data-chat-pane]") ?? document).querySelector<HTMLElement>("[data-slot=goal-plan-card][data-open] [role=group] button")?.click();
    }
    if (activePromptId) {
      setPromptHistory((prev) =>
        activePromptId in prev ? prev : { ...prev, [activePromptId]: { selectedLabel: choice?.label ?? null } },
      );
    }
    setDraft("");
    attachments.clear();
    // A message that picks an option answers the prompt, so the run and the model stay for the next one.
    const answers = activePromptId && !files.length && answersPrompt(text, resolvedPrompts[lastIndex]!.prompt.options);
    const run = answers ? null : runId;
    if (run) setRunId(null);
    const smart = !answers && tiers && tier === "smart";
    if (smart) setTier("balanced");
    const reschedule = place?.onSend?.("message") === "reschedule";
    // eslint-disable-next-line react-hooks/purity -- runs on send, never during render
    const item = { id: generateId(), text: choice?.label ?? text, files, createdAt: Date.now(), ...(run && { run }), ...(smart && { modelTier: "smart" as const }) };
    if (!answers) clearNextStepRef.current?.();
    nextStepSend.submit(item.id, item.text);
    const queueThis = alternate ? mode === "steer" : mode === "queue";
    if (running && queueThis) {
      if (!queue.length) setPaused(false);
      setQueue(current => [...current, item]);
      trackProductEvent("waka_composer_action", { org_id: orgId, action: "queue" });
      return;
    }
    if (running) trackProductEvent("waka_composer_action", { org_id: orgId, action: "steer" });
    // Words can only answer the request this page shows, so the server has to know which one that is.
    const open = place && activePromptId ? promptInteraction(resolvedPrompts[lastIndex]!.prompt) : undefined;
    if (reschedule) {
      setMessages(current => [...current, {
        id: reminderQuestionId(item.id), role: "assistant", parts: [{ type: "text", text: reminderQuestion[locale] }],
      }]);
    }
    submit(queuedUser(item, { ...(choice?.budget ?? choice?.always), ...(open && { open }), ...(reschedule && { reschedule }) }));
  }

  const selectPromptOption = React.useCallback((messageId: string, option: ChatPromptOption) => {
    if (busy || submittingOptionRef.current) return;
    setUnanswered(navigator.onLine ? null : messageId);
    if (!navigator.onLine) return;
    submittingOptionRef.current = true;
    setSendFailed(false);
    setStopFailed(false);
    setPromptHistory((prev) => ({ ...prev, [messageId]: { selectedLabel: option.label } }));
    const { answer } = option;
    const metadata = {
      ...(option.batch
        ? { batchInteraction: option.batch.interactionId, batchSelection: option.batch.selection, batchPreview: option.batch.preview }
        : option.goalCap ? { goalCap: option.goalCap } : option.budget ?? option.always),
      ...(answer && { answer }),
    };
    const id = generateId();
    clicked.current.set(id, messageId);
    place?.onSend?.("answer");
    unlisted.current = true;
    pane?.onSend();
    setRequest({ id, started: performance.now() });
    void Promise.resolve(sendMessage({ id, parts: [{ type: "text", text: answer ? clickMessage(answer.interactionId, option.label) : option.label }], metadata })).finally(() => {
      submittingOptionRef.current = false;
    });
  }, [busy, sendMessage, setRequest, setStopFailed, place, pane]);

  // A guest can stop only the turn that took in their own message, and until it says something that may be another one.
  const stoppable = (busy || pending) && !ending ? !place?.guest || !!(pending ? pending.started : last?.role === "assistant" && rawText(last)) : false;
  const stopTarget = pending?.user.id ?? (streaming ? messages.findLast(message => message.role === "user")?.id : steers[0]?.id);
  const currentTarget = React.useRef(stopTarget);
  React.useLayoutEffect(() => {
    currentTarget.current = stopTarget;
    return () => { currentTarget.current = undefined; };
  }, [stopTarget]);

  async function stopTurn() {
    const messageId = stopTarget;
    if (!messageId || stopping) return;
    setPaused(true);
    setStopping(true);
    setStopFailed(false);
    try {
      if (!await stopWebSend(messageId, () => currentTarget.current === messageId, fetch, conversation)) return;
      noteStopped(messageId);
      setStopped(current => new Set(current).add(messageId));
      if (!pending) await stop();
      for (const controller of steerControllers.current) controller.abort();
      setInterrupted(current => current.filter(send => send.user.id !== messageId));
    } catch (error) {
      if (place && error instanceof Error && error.message === "404") void place.onRefused();
      else setStopFailed(true);
    } finally {
      setStopping(false);
    }
  }

  // Escape stops the reply, unless it means something else where the member is: a menu, a dialog, another field or a draft.
  const onEscape = React.useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !stoppable || stopping || !emptyDraft) return;
    if (keysElsewhere(input.current)) return;
    event.preventDefault();
    void stopTurn();
  });
  React.useEffect(() => {
    if (!active || !stoppable) return;
    const listen = (event: KeyboardEvent) => onEscape(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, [active, stoppable]);

  /** The last reply when it failed, and the message of the member that it was for. Someone else's is theirs to send again. */
  const lastItem = visible[lastIndex], failure = lastItem?.role === "assistant" && !running ? failedReply(textOf(lastItem)) : null;
  const asked = failure?.reason === "error" ? visible.slice(0, lastIndex).findLast(message => message.role === "user") : undefined;
  const again = asked && !isAnswer(asked) && !authorOf(asked) && !stopping ? asked : undefined;
  function askAgain() {
    if (!again) return;
    if (!navigator.onLine) return setHeldOffline(true);
    place?.onSend?.("message");
    const smart = (again.metadata as { modelTier?: string } | undefined)?.modelTier === "smart";
    submit(queuedUser({ id: generateId(), text: textOf(again), files: fileParts(again), createdAt: Date.now(), ...(smart && { modelTier: "smart" as const }) }));
  }

  const drop = {
    onDragEnter: (event: React.DragEvent) => {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      dragDepth.current++;
      setDragging(true);
    },
    onDragOver: (event: React.DragEvent) => {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    },
    onDragLeave: () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (!dragDepth.current) setDragging(false);
    },
    onDrop: (event: React.DragEvent) => {
      dragDepth.current = 0;
      setDragging(false);
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      attachments.add(event.dataTransfer.files, "drop");
      input.current?.focus();
    },
  };
  const dropping = dragging && (
    <div role="status" className="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-primary/60 bg-background/90 font-medium backdrop-blur-sm">
      <Paperclip aria-hidden className="size-7 text-primary" />{t("chatDropFiles")}
    </div>
  );
  const track = (messageId: string) => (node: HTMLDivElement | null) => {
    if (messageId === replyId) replyElement.current = node;
    if (messageId === approvalId) approvalElement.current = node;
  };
  const bubble = (message: UIMessage) => (
    <>
      <UserAttachments files={fileParts(message)} theirs={!!authorOf(message)} />
      {textOf(message) ? (
        <p className={cn("max-w-[85%] rounded-2xl bg-muted px-4 py-2.5 text-[15px] leading-6 break-words whitespace-pre-wrap text-foreground", authorOf(message) ? "rounded-bl-xs" : "rounded-br-xs")}>
          <UserMessageText text={textOf(message)} knownSkills={knownSkills} models={commands} />
        </p>
      ) : null}
    </>
  );
  const [loaded] = React.useState(() => new Set(initialMessages.map(message => message.id)));
  const suggestionId = React.useId();
  const warningId = React.useId();
  // The web adapter consumes exact options as answers. A free-form follow-up
  // supersedes the open card, even when the same action is offered again later.
  const approval = activePromptId && activePromptId === approvalId ? resolvedPrompts[lastIndex]?.prompt : null;
  const withdrawsApproval = approval && !running && !stopping && !attachments.blocked &&
    (attachments.files.length > 0 || (!!draft.trim() && (!!webBatchCard(approval.body) || !answersPrompt(draft, approval.options))));
  const [actionPollTick, setActionPollTick] = React.useState(0);
  const lastAssistantId = messages.at(-1)?.role === "assistant" ? messages.at(-1)!.id : null;
  const nextStep = useNextStep({
    orgId: saved ? orgId : null, conversation: jobId, answered: main ? answeredMessage(messages, loaded, request?.reply) : null,
    lastReplyId: lastAssistantId,
    streaming: busy, empty: emptyDraft,
    quiet: active && hasUserTurn && !running && !interrupted.length && !queue.length && !rejected.length && !sendFailed && !error &&
      !resolvedPrompts.some(item => item && !item.disabled) &&
      !continuesElsewhere(visibleItems.at(-1)?.text ?? ""),
    onAccept: text => {
      nextStepSend.accept(text);
      setDraft(text);
      setCaret(null);
      input.current?.focus();
      requestAnimationFrame(() => input.current?.setSelectionRange(text.length, text.length));
    },
    onActionDispatched: (sent) => {
      if (sent) {
        unlisted.current = true;
        pane?.onSend();
        const user: UIMessage = { id: sent.messageId, role: "user", parts: [{ type: "text", text: sent.text }] };
        setInterrupted(current => current.some(item => item.user.id === sent.messageId) ? current : [...current, { user, since: Date.now(), confirmed: true, started: "elsewhere" }]);
      }
      setActionPollTick(n => n + 1);
    },
  });
  React.useLayoutEffect(() => {
    clearNextStepRef.current = () => {
      const s = nextStep.actionSet?.scheduleState?.status;
      if (s !== "setting" && s !== "waiting_confirmation") nextStep.clearActions();
    };
  }, [nextStep]);
  React.useEffect(() => {
    if (!actionPollTick || streaming) return;
    fetch(historyUrl(conversation), { method: "GET", cache: "no-store" })
      .then(r => (r.ok ? r.json() : null))
      .then((history: ChatHistory | null) => {
        if (!history?.messages) return;
        setOpenCard(history.openCard);
        setMessages(history.messages);
        setInterrupted(current => current.filter(send =>
          history.running?.messageId === send.user.id ||
          !history.messages.some(m => m.role === "assistant" && m.id.startsWith(webReplyPrefix(send.user.id)) && textOf(m)),
        ));
      })
      .catch(() => {});
  }, [actionPollTick, conversation, streaming, setMessages]);
  React.useEffect(() => { nextStepSend.change(draft); }, [draft, nextStepSend]);
  const held = !emptyDraft || queue.length > 0 || rejected.length > 0;
  const reportActivity = React.useEffectEvent((activity: { running: boolean; held: boolean }) => pane?.onActivity(activity));
  React.useEffect(() => reportActivity({ running, held }), [running, held]);
  React.useEffect(() => () => reportActivity({ running: false, held: false }), []);
  const takeFocus = React.useEffectEvent(() => {
    // The member may have opened something or begun to type while the conversation loaded. The rest of their words would be sent to Waka.
    if (pane?.takeFocus(keysElsewhere(input.current))) input.current?.focus();
  });
  React.useEffect(() => { if (active) takeFocus(); }, [active, pane?.focus]);
  const detach = React.useEffectEvent(() => {
    const user = messages.findLast(message => message.role === "user");
    if (!user) return;
    detached.current = true;
    void stop();
    setInterrupted(current => [...current, { user, since: Date.now(), confirmed: true, started: "here" }]);
  });
  // Only once the reply has begun, so the server surely has the message.
  const mayStream = pane?.streams ?? true;
  React.useEffect(() => {
    if (mayStream || status !== "streaming") return;
    const timer = window.setTimeout(() => detach());
    return () => window.clearTimeout(timer);
  }, [mayStream, status]);
  // One line stands between the buttons. A longer text gets the whole width above them until it is gone, so the box does not jump back.
  const [wrapped, setWrapped] = React.useState(false);
  const tall = !!place || (wrapped && !!draft) || draft.includes("\n") || draft.length > 90 || (nextStep.text?.length ?? 0) > 60;
  const crowded = !!tiers;
  const unready = stopping || (!draft.trim() && !attachments.files.length) || attachments.blocked;
  /** While Waka answers, a message can join in or wait for the end. */
  const later = running && !activePromptId;
  const closed = place?.closed ?? (deleted ? t("chatGone") : null);
  const discard = (id: string) => setRejected(current => current.filter(item => item.id !== id));
  const placeholder = place ? place.placeholder(!!activePromptId && resolvedPrompts[lastIndex]!.prompt.kind === "approval") : t("chatPlaceholder");
  const attached = (
    <ComposerAttachments items={attachments.items} skipped={attachments.skipped} onAcknowledgeSkipped={attachments.acknowledgeSkipped}
      onInline={(id, paste) => {
        attachments.remove(id);
        const result = restorePaste(draft, paste, input.current?.selectionStart ?? draft.length);
        setDraft(result.value);
        input.current?.focus();
        requestAnimationFrame(() => input.current?.setSelectionRange(result.caret, result.caret));
        trackProductEvent("waka_composer_action", { org_id: orgId, action: "keep_inline" });
      }}
      onRemove={attachments.remove} onRetry={attachments.retry} />
  );
  const room = useComposerRoom(active && !place?.docked, matches.length > 0);
  // The text is back in the box. One that the member had begun there meanwhile is another one, and what was not sent stands above it.
  const retry = !running && !stopping && !attachments.blocked && !rejected.length && (draft.trim() || attachments.files.length) ? () => send() : undefined;
  const composer = closed ? (
    <div ref={room}>
      {/* Words that were not sent stay readable. An unfinished draft is back in the box once it opens again. */}
      <RejectedDrafts drafts={draft.trim() ? [...rejected, { id: "draft", role: "user", parts: [{ type: "text", text: draft }] }] : rejected}
        discard={id => id === "draft" ? setDraft("") : discard(id)} />
      <p className="border-t border-border pt-4 text-sm text-muted-foreground">{closed}</p>
    </div>
  ) : (
    <div ref={room}>
      {stopFailed && (busy || pending) ? <p role="alert" className="mb-2 text-sm text-destructive">{t("chatStopError")}</p> : null}
      {heldOffline ? <p role="alert" className="mb-2 flex items-center gap-2 text-sm text-muted-foreground"><WifiOff aria-hidden className="size-4 shrink-0" />{t("chatOffline")}</p>
        : sendFailed ? <SendFailed onRetry={retry} className="mb-2" /> : null}
      <RejectedDrafts drafts={rejected} canRestore={emptyDraft}
        restore={user => { restoreDraft(user); input.current?.focus(); }}
        discard={discard} />
      {main && !jobId && !running && !hasUserTurn ? <ChatAppsHint chatApps={chatApps} /> : null}
      <ChatQueue items={queue} paused={paused} canSend={!stopping && !activePromptId} canEdit={emptyDraft}
        onAction={(action, item) => {
          setQueue(current => current.filter(entry => entry.id !== item.id));
          trackProductEvent("waka_composer_action", { org_id: orgId, action });
          if (action === "send_now") submit(queuedUser(item));
          if (action === "edit") {
            restoreDraft(queuedUser(item));
            input.current?.focus();
          }
        }} />
      <form
        className={cn(
          "@container relative rounded-2xl border border-input bg-card transition-colors focus-within:border-input-hover dark:bg-input/30",
          dragging && "border-primary ring-2 ring-primary/30",
        )}
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        {runId ? <ContinuedRun key={runId} orgId={orgId} runId={runId} onRemove={() => { setRunId(null); input.current?.focus(); }} /> : null}
        {attached}
        {matches.length > 0 && (
          <ul id="skill-suggestions" role="listbox" aria-label={t(prefix ? "modelCommands" : "navSkills")}
            className="absolute inset-x-0 bottom-full z-10 mb-1 max-h-66 overflow-y-auto rounded-lg border bg-popover p-1 shadow-overlay">
            {matches.map((name, index) => (
              <li key={name} id={`skill-option-${index}`} role="option" aria-selected={selected === index}
                className="flex h-8 cursor-default items-center gap-4 rounded-sm px-2.5 text-sm aria-selected:bg-accent max-md:h-11"
                onMouseDown={(event) => event.preventDefault()} onPointerMove={() => { if (index !== selected) setSelected(index); }} onClick={() => complete(name)}>
                <span className="shrink-0 truncate font-medium @lg:w-48">{prefix ? "!" : "/"}{name}</span>
                <span className="min-w-0 truncate text-2sm text-muted-foreground">
                  {prefix ? settings && modelDisplayName(name === "fast" ? settings.effectiveFastModel : settings.effectiveDeepModel)
                    : name === "usage" && usage ? t("chatUsageCommand") : about.get(name)}
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className={cn("flex flex-wrap gap-1.5 p-2", tall ? "items-center" : "items-end")}>
        <div className={cn("min-w-0", tall ? "order-first basis-full px-2 pt-1" : "flex-1", !tall && crowded && "@max-lg:order-first @max-lg:basis-full @max-lg:px-2 @max-lg:pt-1")}>
          <div className="relative min-w-0">
            {showMirror ? <ComposerSkillMirror mirrorRef={mirror} parts={skillCommand} text={draft} models={commands} /> : null}
            {/* There before its text, because screen readers announce only what changes in it. */}
            {main ? <span id={suggestionId} role="status" className="sr-only">{nextStep.text ? t("chatNextStep", { text: nextStep.text }) : null}</span> : null}
            {nextStep.text ? <NextStepSuggestion text={nextStep.text} onTap={() => nextStep.accept("touch")} /> : null}
            <textarea
              ref={input}
              name="message"
              aria-autocomplete="list"
              aria-controls={matches.length ? "skill-suggestions" : undefined}
              aria-activedescendant={matches[selected] ? `skill-option-${selected}` : undefined}
              rows={1}
              value={draft}
              onScroll={syncMirror}
              onSelect={event => {
                const { selectionStart, selectionEnd } = event.currentTarget;
                if (selectionStart !== caret || selectionStart !== selectionEnd) setCaret(null);
              }}
              onBlur={() => setCaret(null)}
              onPaste={(event) => {
                const files = [...event.clipboardData.files];
                if (!files.length) {
                  if (attachments.items.length >= CHAT_UPLOAD_MAX_FILES) return;
                  const text = event.clipboardData.getData("text/plain");
                  const file = longPasteFile(text, attachments.items.map(item => item.name));
                  if (!file) return;
                  event.preventDefault();
                  const { selectionStart: start, selectionEnd: end } = event.currentTarget;
                  attachments.add([file], "paste", { text, draft, start, end });
                  return;
                }
                // Pasting a screenshot attaches it; pasted text, if any, still goes into the box.
                if (!event.clipboardData.getData("text/plain")) event.preventDefault();
                attachments.add(files, "paste");
              }}
              onChange={(event) => {
                nextStepSend.change(event.currentTarget.value);
                setDraft(event.currentTarget.value);
                setWrapped(!!event.currentTarget.value && (wrapped || event.currentTarget.scrollHeight > ONE_LINE));
                setCaret(event.currentTarget.selectionStart);
                setSelected(null);
                setDismissed(false);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                if (matches.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
                  event.preventDefault();
                  const next = event.key === "ArrowDown" ? (selected + 1) % matches.length
                    : (selected <= 0 ? matches.length - 1 : selected - 1);
                  setSelected(next);
                  document.getElementById(`skill-option-${next}`)?.scrollIntoView({ block: "nearest" });
                  return;
                }
                if (matches.length && event.key === "Escape") {
                  event.preventDefault();
                  setDismissed(true);
                  return;
                }
                const choice = matches[selected];
                if (choice && (event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
                  event.preventDefault();
                  complete(choice);
                  return;
                }
                if (nextStep.onKeyDown(event)) return;
                const alternate = alternateSend(event);
                if (event.key !== "Enter" || (event.shiftKey && !alternate)) return;
                event.preventDefault();
                send(alternate);
              }}
              placeholder={nextStep.text ? "" : placeholder}
              aria-label={placeholder}
              aria-describedby={withdrawsApproval ? warningId : nextStep.text ? suggestionId : undefined}
              className={cn(
                "field-sizing-content z-10 block min-h-9 w-full resize-none overflow-x-hidden overflow-y-auto bg-transparent outline-none placeholder:text-muted-foreground",
                nextStep.text ? "absolute inset-0 h-full" : "relative max-h-52",
                COMPOSER_FIELD_CLASSES,
                showMirror ? "text-transparent caret-foreground selection:bg-primary/20 selection:text-transparent dark:selection:bg-primary/35" : "text-foreground",
              )}
            />
          </div>
          {withdrawsApproval && (
            <p id={warningId} role="status" className="pb-2 text-sm text-amber-800 dark:text-amber-300">
              {t("chatWithdrawApproval")}
            </p>
          )}
        </div>
          <input
            ref={filePicker}
            className="hidden"
            multiple
            onChange={(event) => {
              attachments.add(event.currentTarget.files ?? [], "picker");
              event.currentTarget.value = "";
              input.current?.focus();
            }}
            tabIndex={-1}
            type="file"
          />
          <button
            type="button"
            onClick={() => filePicker.current?.click()}
            aria-label={t("chatAttach")}
            title={t("chatAttach")}
            className={cn("flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
              !tall && "order-first", !tall && crowded && "@max-lg:order-none")}
          >
            <Paperclip aria-hidden className="size-[18px]" />
          </button>
          {/* The switch stays beside Send, however tall the message gets. */}
          {tall || crowded ? <div className={cn("flex-1", !tall && "hidden @max-lg:block")} /> : null}
          <ComposerModelPicker settings={settings} value={tier}
            steersCurrentReply={running && !activePromptId && mode === "steer"}
            onChange={next => {
              setTier(next);
              if (next === "smart") trackProductEvent("waka_model_command", { org_id: orgId, command: "deep", stage: "selected" });
            }} />
          {stoppable && (
            <button
              type="button"
              onClick={() => void stopTurn()}
              disabled={stopping}
              aria-label={t("chatStop")}
              title={`${t("chatStop")} · Esc`}
              aria-keyshortcuts="Escape"
              className="flex size-9 shrink-0 items-center justify-center rounded-full bg-foreground text-background transition-colors hover:bg-foreground/85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <Square aria-hidden className="size-3 fill-current" />
            </button>
          )}
          {(!running || ending || !emptyDraft) && (
            <div className="flex shrink-0">
              <button
                type="submit"
                disabled={unready}
                aria-label={later ? `${t("chatSend")} · ${t(mode === "queue" ? "chatQueue" : "chatSteer")}` : t("chatSend")}
                title={later ? t(mode === "queue" ? "chatQueue" : "chatSteer") : undefined}
                className={cn(SEND_BUTTON, "w-9 rounded-full", later && "rounded-r-none")}
              >
                <ArrowUp aria-hidden className="size-[18px]" strokeWidth={2.25} />
              </button>
              {later ? <SendWhen mode={mode} disabled={unready} onChoose={(chosen) => {
                setMode(chosen);
                try { localStorage.setItem(SEND_MODE_KEY, chosen); } catch { /* Private browsing can disable storage. */ }
                send(chosen !== mode);
                input.current?.focus();
              }} /> : null}
            </div>
          )}
        </div>
      </form>
    </div>
  );

  const parts = {
    messages: visible, prompts: resolvedPrompts, waiting, progress, pending: !!pending, failed: sendFailed || heldOffline, browser,
    sending, stopped, unanswered: unansweredCard, failedLast: again && lastItem!.id, askAgain,
    writing: streaming && last?.role === "assistant" ? last.id : undefined, track, choose: selectPromptOption, bubble,
  };
  if (place) {
    return (
      <place.Layout {...parts} aside={(index) => visibleItems[index]!.aside} drop={closed ? {} : drop} dropping={dropping}
        composer={composer} attached={attached} blocked={attachments.blocked} draft={draft} setDraft={setDraft} send={send} />
    );
  }

  return (
    <div className={cn("relative flex flex-col", CHAT_HEIGHT)} {...drop}>
      {dropping}
      <h1 className="sr-only">{pane?.title ?? t("navChat")}</h1>
      {visible.length === 0 && !waiting ? (
        <div className={cn(column, "flex min-h-0 flex-1 flex-col items-center justify-center gap-4 text-center")}>
          <span aria-hidden><WakaMark className="size-11" /></span>
          <p className="text-lg font-medium text-foreground">{t("chatEmptyTitle")}</p>
        </div>
      ) : (
        <ChatMessages {...parts} surface="chat" column={column} sentAt={sentAt}>
          {main ? (
            <NextStepActions
              actionSet={nextStep.actionSet}
              actionError={nextStep.actionError}
              submitting={nextStep.submitting}
              orgId={orgId}
              onClickAction={index => void nextStep.clickAction(index)}
              onShown={nextStep.markActionsShown}
            />
          ) : null}
        </ChatMessages>
      )}
      <div className={cn(column, "pb-5")}>
      {!hasUserTurn && !busy && !draft.trim() && starters.length > 0 ? (
        <section aria-label={t("chatStartersTitle")} className="mb-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3 text-2sm">
            <span className="text-muted-foreground">{t("chatStartersTitle")}</span>
            <Link href="/skills" className="shrink-0 font-medium text-primary hover:underline">{t("chatStartersBrowseAll")}</Link>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {starters.map((card, index) => (
              <ChatStarterButton card={card} slot={index + 1} orgId={orgId} impressionKey={`${setKey}:${index}`} seen={seenStarters}
                key={`${card.source}:${card.name}`}
                onSelect={() => {
                  trackProductEvent("waka_skill_selected", { origin: "starter", source_kind: card.source, org_id: orgId });
                  setDraft(skillCommandText(card.name, card.prompts[0]));
                  input.current?.focus();
                }}
              />
            ))}
          </div>
        </section>
      ) : null}
      {composer}
      </div>
    </div>
  );
}

/** The message is back in the box below, so one click sends it once more. */
function SendFailed({ onRetry, className }: { onRetry?: () => void; className?: string }) {
  const { t } = useLocale();
  return (
    <div role="alert" className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-destructive", className)}>
      <span className="flex items-center gap-1.5"><CircleAlert aria-hidden className="size-4 shrink-0" />{t("chatSendError")}</span>
      {onRetry ? <Button type="button" variant="outline" size="sm" onClick={onRetry}>{t("retry")}</Button> : null}
    </div>
  );
}

/** Under a message while the pointer or the focus is on it: copy, and when it was written. A touch screen shows copy under Waka's words. */
function MessageFoot({ text, at, own = false }: { text: string; at?: string; own?: boolean }) {
  const { locale } = useLocale();
  const timeZone = useMemberTimeZone(), now = useNow();
  return (
    <div className={cn(
      "absolute top-full z-10 flex h-7 items-center gap-1 text-xs text-muted-foreground transition-opacity group-focus-within/message:opacity-100 group-hover/message:opacity-100 pointer-fine:opacity-0",
      own ? "right-0 flex-row-reverse pointer-coarse:hidden" : "-left-1.5 pointer-coarse:static pointer-coarse:-mb-3 pointer-coarse:-ml-1.5",
    )}>
      <ChatCopy text={text} own={own} />
      {at ? <time dateTime={at} title={momentLabel(at, now, timeZone, locale)} className="pointer-coarse:hidden">{timeLabel(at, timeZone, locale)}</time> : null}
    </div>
  );
}

/**
 * The conversation itself, drawn the same wherever one stands: Waka's words and cards, what people wrote and clicked, and what
 * Waka does right now.
 */
export function ChatMessages({ surface, column, sentAt, label, messages, prompts, waiting, progress, pending, writing, browser, sending, stopped, unanswered, failedLast, askAgain, track, choose, bubble, before, onScroll, highlightedMessageId = null, focusMessageNonce = 0, children }:
  Partial<ChatParts> & Pick<ChatParts, "messages" | "prompts"> & {
    surface: "chat" | "goal";
    /** The classes of the column the messages stand in, when the whole width scrolls. */
    column?: string;
    /** When the messages went out whose time the history has not said yet, by ID. */
    sentAt?: Readonly<Record<string, string>>;
    /** Names a conversation that takes the focus once what had it is gone. */
    label?: string;
    /** What stands above the message at this index. One index further, what follows the last. */
    before?: (index: number) => React.ReactNode;
    onScroll?: React.UIEventHandler<HTMLElement>;
    /** Highlights and scrolls to one message (for example a waiting question opened from a goal modal or Activity). */
    highlightedMessageId?: string | null;
    /** Incremented when the caller explicitly requests re-scrolling to `highlightedMessageId`. */
    focusMessageNonce?: number;
    /** What stands below everything else, in line with Waka's words. */
    children?: React.ReactNode;
  }) {
  const { t, locale } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const timeZone = useMemberTimeZone(), now = useNow();
  const chat = surface === "chat";
  const times = messages.map((message) => timeOf(message) ?? sentAt?.[message.id]);
  const paused = chat ? pauses(times, now, timeZone) : [];
  const stoppedUnder = stopped?.size ? stoppedLines(messages, stopped, textOf) : null;
  return (
    <Conversation className="min-h-0 flex-1 outline-hidden" initial={highlightedMessageId || chat ? "instant" : "smooth"} aria-label={label} tabIndex={label ? -1 : undefined} onScrollCapture={onScroll}>
      <ScrollToHighlightedMessage messageId={highlightedMessageId} nonce={focusMessageNonce} />
      <ConversationContent scrollClassName={chat ? undefined : "goal-scroll"} className={cn("gap-7 pb-10", chat ? "pt-8" : column ? "pt-6" : "px-0 pt-6 md:px-2", column)}>
        {messages.map((message, index) => {
          const at = times[index];
          const divider = (message.metadata as { divider?: string } | undefined)?.divider;
          const above = before?.(index) ?? (paused[index] && at ? (
            <p className="text-center text-xs text-muted-foreground"><time dateTime={at}>{momentLabel(at, now, timeZone, locale)}</time></p>
          ) : null);
          const prompt = prompts[index] ?? null;
          const author = authorOf(message);
          const click = message.role === "user" ? parseClickMessage(textOf(message)) : null;
          // The card shows what was clicked. A prompt that is no longer a card gets a line under it, as does what someone else chose.
          const card = click && prompts.find(item => item?.selectedLabel && encodeURIComponent(promptInteraction(item.prompt) ?? "") === click.interactionId);
          const highlighted = Boolean(highlightedMessageId && message.id === highlightedMessageId);
          return (
            <React.Fragment key={message.id}>
              {above}
              {divider && <div className="flex items-center gap-3 text-center text-xs text-muted-foreground">
                <span className="h-px flex-1 bg-border" />{divider}<span className="h-px flex-1 bg-border" />
              </div>}
              {message.role === "assistant" ? (
                <div
                  data-message-id={message.id}
                  data-highlighted={highlighted ? "true" : undefined}
                  className={cn(
                    "is-assistant flex gap-3.5 transition-colors duration-200",
                    chat && "group/message",
                    highlighted && "rounded-xl bg-primary/5 px-3 py-3",
                  )}
                  ref={track?.(message.id)}
                >
                  <AssistantAvatar className={chat ? "flex size-7" : undefined} />
                  <AssistantText
                    messageId={message.id}
                    issuedSignIn={(message.metadata as { issuedSignIn?: boolean } | undefined)?.issuedSignIn === true}
                    orgId={orgId}
                    text={textOf(message)}
                    isAnimating={message.id === writing}
                    resolvedPrompt={prompt}
                    optionsGroupLabel={t("chatResponseOptions")}
                    onSelectOption={(option) => choose?.(message.id, option)}
                    unanswered={unanswered === message.id}
                    onAskAgain={failedLast === message.id ? askAgain : undefined}
                    stopped={stoppedUnder?.has(message.id) ?? false}
                    surface={surface}
                    at={at}
                  />
                </div>
              ) : click ? card && !(author && card.prompt.kind === "choice") ? null : (
                <ChatLine>{author ? `${author.name}: ` : null}{click.label}</ChatLine>
              ) : (
                <div className={cn("is-user flex flex-col gap-1.5", author ? "items-start" : "items-end", chat && "group/message relative")}>
                  {author ? (
                    <p className={cn("max-w-[85%] text-[13px] break-words text-muted-foreground", !above && authorOf(messages[index - 1])?.memberId === author.memberId && "sr-only")}>{author.name}</p>
                  ) : null}
                  {bubble?.(message)}
                  {sending === message.id ? <p role="status" className="text-xs text-muted-foreground">{t("chatSending")}</p> : null}
                  {chat && textOf(message) ? <MessageFoot text={textOf(message)} at={at} own /> : null}
                </div>
              )}
              {/* Stopped before Waka wrote anything. */}
              {message.role === "user" && stoppedUnder?.has(message.id) && !(waiting && index === messages.length - 1) ? <Stopped className="pl-[42px]" /> : null}
            </React.Fragment>
          );
        })}
        {before?.(messages.length)}
        {waiting || progress ? (
          <div role="status" className={cn("flex items-center gap-3.5", !waiting && "-mt-4 pl-[42px]")}>
            {waiting ? <AssistantAvatar /> : null}
            <span aria-hidden className="flex h-7 items-center gap-1">
              {[0, 1, 2].map((dot) => <span key={dot} className="chat-typing-dot size-1.5 rounded-full bg-muted-foreground" />)}
            </span>
            <span className={chat || pending || progress ? "truncate text-sm text-muted-foreground" : "sr-only"}>{progress ?? t(pending ? "chatStillWorking" : "chatWorking")}</span>
          </div>
        ) : null}
        {browser ? (
          <a href={`/browser/${browser}?starting`} target="_blank" rel="noreferrer" className="-mt-4 ml-[42px] self-start text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground">
            {t("browserWatch")}
          </a>
        ) : null}
        {children ? <div data-chat-end tabIndex={-1} className="flex flex-col gap-5 pl-[42px] text-[15px] leading-6 break-words outline-hidden">{children}</div> : null}
      </ConversationContent>
      {/* Replies scroll away under a short fade instead of being cut off at the composer. */}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-linear-to-t from-background to-transparent" />
      <ConversationScrollButton aria-label={t("chatScrollToBottom")} className="bottom-3 size-8 border-border bg-card text-foreground shadow-overlay hover:bg-muted" variant="outline" />
    </Conversation>
  );
}

const SEND_BUTTON = "flex h-9 items-center justify-center bg-primary text-primary-foreground transition-colors hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:bg-muted disabled:text-subtle-foreground";

/** Scroll a highlighted message into view once loaded, pausing StickToBottom so it is not pulled back to the end. */
function ScrollToHighlightedMessage({ messageId, nonce }: { messageId: string | null; nonce: number }) {
  const { scrollRef, stopScroll } = useStickToBottomContext();
  React.useEffect(() => {
    if (!messageId) return;
    const root = scrollRef.current;
    if (!root) return;
    const target = root.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`);
    if (!target) return;
    stopScroll();
    const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
  }, [messageId, nonce, scrollRef, stopScroll]);
  return null;
}

/** The other half of Send while Waka answers: what becomes of the message. Choosing sends it, and the next one goes the same way. */
function SendWhen({ mode, disabled, onChoose }: { mode: SendMode; disabled: boolean; onChoose: (mode: SendMode) => void }) {
  const { t } = useLocale();
  const mac = typeof navigator !== "undefined" && /Mac|iP/.test(navigator.platform);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={t("chatSendWhen")} title={t("chatSendWhen")} disabled={disabled}
        className={cn(SEND_BUTTON, "w-7 rounded-r-full border-l border-primary-foreground/25 pr-1 data-popup-open:bg-primary-hover")}>
        <ChevronDown aria-hidden className="size-4" />
      </DropdownMenuTrigger>
      {/* The message box takes the focus back, also when nothing was chosen. */}
      <DropdownMenuContent side="top" className="min-w-64" finalFocus={() => document.querySelector<HTMLElement>("[data-chat-pane]:not([hidden]) textarea[name=message], textarea[name=message]")}>
        <DropdownMenuRadioGroup value={mode}>
          {(["steer", "queue"] as const).map((value) => (
            <DropdownMenuRadioItem key={value} value={value} closeOnClick onClick={() => onChoose(value)}>
              <span className="flex-1">{t(value === "queue" ? "chatQueue" : "chatSteer")}</span>
              <kbd className="font-sans text-xs text-muted-foreground max-md:hidden">{value === mode ? "↵" : mac ? "⌘⇧↵" : "Ctrl ⇧ ↵"}</kbd>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The member ended the reply, so nothing went wrong. */
function Stopped({ className }: { className?: string }) {
  const { t } = useLocale();
  return <p data-slot="chat-stopped" className={cn("text-2sm text-muted-foreground", className)}>{t("chatStopped")}</p>;
}

const FAILED = { error: "chatFailed", refused: "chatFailedRefused", payment: "chatFailedPayment", model: "chatFailedModel" } as const satisfies Record<FailedReply["reason"], TranslationKey>;

/** In place of the end of a reply that Waka could not finish. The number is for whoever looks into it. */
function ReplyFailed({ failure, onAskAgain, className }: { failure: FailedReply; onAskAgain?: () => void; className?: string }) {
  const { t } = useLocale();
  return (
    <div data-slot="chat-reply-failed" className={cn("flex items-start gap-2 text-sm leading-6", className)}>
      <CircleAlert aria-hidden className="mt-1 size-4 shrink-0 text-destructive" />
      <div className="min-w-0">
        <p>{t(FAILED[failure.reason])}</p>
        {failure.errorId ? <p className="text-xs leading-5 break-all text-muted-foreground">{t("chatErrorId", { id: failure.errorId })}</p> : null}
        {onAskAgain ? <Button type="button" variant="outline" size="sm" className="mt-2" onClick={onAskAgain}>{t("retry")}</Button> : null}
      </div>
    </div>
  );
}

/** Something that happened, as a quiet line under Waka's words: an option someone clicked, or what a goal wrote down. */
export function ChatLine({ icon: Icon = Check, className, children }: { icon?: LucideIcon; className?: string; children: React.ReactNode }) {
  return (
    <div className={cn("-mt-4 flex gap-1.5 pl-[42px] text-sm text-muted-foreground", className)}>
      <Icon aria-hidden className="mt-[3px] size-3.5 shrink-0" />{children}
    </div>
  );
}

/** The stopped run the next message continues. The server checks again on send that this member may continue it. */
function ContinuedRun({ orgId, runId, onRemove }: { orgId: string | null; runId: string; onRemove: () => void }) {
  const { t, locale } = useLocale();
  const [run, setRun] = React.useState<Awaited<ReturnType<typeof loadContinuedRun>>>(null);
  const refused = React.useEffectEvent(() => {
    toast.error(t("chatContinueRunGone"));
    onRemove();
  });
  React.useEffect(() => {
    if (!orgId) return;
    const controller = new AbortController();
    void loadContinuedRun(orgId, runId, controller.signal).then((loaded) => {
      if (controller.signal.aborted) return;
      if (loaded) setRun(loaded);
      else refused();
    });
    return () => controller.abort();
  }, [orgId, runId]);
  return (
    <div className={cn(run && "flex items-start gap-2 border-b border-border px-3.5 py-2 text-[13px]")}>
      {run ? <CalendarClock aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.7} /> : null}
      {/* There before its text, because screen readers announce only what changes in it. */}
      <p role="status" className="min-w-0 flex-1 break-words">
        {run ? run.title ? t("chatContinueRun", { title: run.title }) : t("chatContinueRunUntitled") : null}
        {run?.continuedAt ? <span className="text-muted-foreground"> {t("chatContinuedBefore", {
          time: new Date(run.continuedAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }) })}</span> : null}
      </p>
      {run ? (
        <button type="button" onClick={onRemove} aria-label={t("chatContinueRunRemove")} title={t("chatContinueRunRemove")}
          className="shrink-0 rounded-sm p-0.5 text-muted-foreground hover:text-foreground">
          <X aria-hidden className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}

function RejectedDrafts({ drafts, canRestore = false, restore, discard }: {
  drafts: UIMessage[];
  canRestore?: boolean;
  restore?: (user: UIMessage) => void;
  discard: (id: string) => void;
}) {
  const { t } = useLocale();
  if (!drafts.length) return null;
  return (
    <div className="mb-2 max-h-44 space-y-2 overflow-auto">
      {drafts.map(user => (
        <div key={user.id} className="rounded-xl border p-3 text-sm">
          <p className="whitespace-pre-wrap break-words">{textOf(user)}</p>
          <p className="break-all text-muted-foreground">{fileParts(user).map(file => file.filename).join(" · ")}</p>
          <div className="mt-2 flex gap-4">
            {restore ? <button type="button" disabled={!canRestore} className="font-medium disabled:opacity-50"
              onClick={() => restore(user)}>{t("chatRestoreDraft")}</button> : null}
            <button type="button" className="text-muted-foreground"
              onClick={() => discard(user.id)}>{t("chatDiscardDraft")}</button>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Both the document and the content itself must be visible. */
function whenVisible(element: Element, report: () => void) {
  if (typeof IntersectionObserver === "undefined") return;
  let intersecting = false;
  const check = () => {
    if (intersecting && document.visibilityState === "visible") {
      cleanup();
      report();
    }
  };
  const observer = new IntersectionObserver(([entry]) => {
    intersecting = !!entry?.isIntersecting;
    check();
  });
  const cleanup = () => {
    observer.disconnect();
    document.removeEventListener("visibilitychange", check);
  };
  document.addEventListener("visibilitychange", check);
  observer.observe(element);
  return cleanup;
}

/** A reply as markdown. A scheduled task's result shows its heading line as a small label above the reply. */
function AssistantText({
  issuedSignIn,
  messageId,
  orgId,
  text,
  isAnimating,
  resolvedPrompt,
  optionsGroupLabel,
  onSelectOption,
  unanswered,
  onAskAgain,
  stopped,
  surface,
  at,
}: {
  at?: string;
  /** The answer to its card did not arrive. */
  unanswered: boolean;
  /** Set on a reply that failed and can be asked for once more. */
  onAskAgain?: () => void;
  stopped: boolean;
  surface: "chat" | "goal";
  issuedSignIn: boolean;
  messageId: string;
  orgId?: string | null;
  text: string;
  isAnimating: boolean;
  resolvedPrompt: ResolvedMessagePrompt | null;
  optionsGroupLabel: string;
  onSelectOption: (option: ChatPromptOption) => void;
}) {
  const { t } = useLocale();
  const submission = skillReviewId(text);
  const access = docAccessMessage(text);
  const card = submission || access?.request;
  const scheduled = isAnimating ? null : scheduledReply(text);
  const signIn = !issuedSignIn || scheduled || resolvedPrompt ? null : parseChatSignIn(text);
  const markdown = resolvedPrompt ? resolvedPrompt.prompt.body : scheduled ? withoutPromptAnswers(scheduled.body) : signIn ? signIn.body
    // The rest of the message is the link that stands in for the card in places without it.
    : card ? text.split("\n").find((line) => line && !line.startsWith("<!--")) ?? ""
    : withoutPromptAnswers(access?.body ?? text);
  const batch = resolvedPrompt && webBatchCard(markdown);
  const approvalCard = resolvedPrompt && !batch && resolvedPrompt.prompt.kind === "approval"
    ? parseApprovalCardContent(markdown)
    : null;
  const failure = resolvedPrompt || card || signIn ? null : failedReply(markdown);
  const prose = batch ? batch.intro : approvalCard ? approvalCard.intro : failure ? failure.body : markdown;
  return (
    <div className={cn("min-w-0 flex-1 text-[15px] text-foreground", surface === "chat" ? "relative pt-0.5 leading-6" : "pt-[3px] leading-7")}>
      {scheduled ? (
        <p className="mb-1 flex items-center gap-1.5 text-[13px] leading-6 text-muted-foreground">
          <CalendarClock aria-hidden className="size-3.5 shrink-0" strokeWidth={1.7} />
          {scheduled.heading}
        </p>
      ) : null}
      {prose ? (
        <MessageResponse animated isAnimating={isAnimating} className="[&>*:last-child]:mb-0!">{prose}</MessageResponse>
      ) : null}
      {submission ? <SkillSubmissionCard key={submission} id={submission} orgId={orgId} /> : null}
      {access?.request ? <DocAccessCard request={access.request} /> : null}
      {signIn ? <ChatSignInCard messageId={messageId} orgId={orgId} service={signIn.service} url={signIn.url} settled={signIn.settled} /> : null}
      {resolvedPrompt?.prompt.goal ? (
        <GoalPlanCard surface={surface} plan={resolvedPrompt.prompt.goal} resolved={resolvedPrompt} onSelect={onSelectOption} className={cn("max-w-[560px]", prose ? "mt-3" : "mt-0.5")} />
      ) : batch && resolvedPrompt ? (
        <BatchApprovalChoices key={batch.id} card={batch} disabled={resolvedPrompt.disabled} paused={resolvedPrompt.paused}
          readOnly={resolvedPrompt.readOnly} selectedLabel={resolvedPrompt.selectedLabel} onSelect={onSelectOption} />
      ) : approvalCard && resolvedPrompt ? (
        <ChatApprovalCard
          superseded={resolvedPrompt.superseded}
          heading={approvalCard.heading}
          details={approvalCard.details}
          options={resolvedPrompt.prompt.options}
          disabled={resolvedPrompt.disabled}
          paused={resolvedPrompt.paused}
          readOnly={resolvedPrompt.readOnly}
          selectedLabel={resolvedPrompt.selectedLabel}
          groupLabel={optionsGroupLabel}
          onSelect={onSelectOption}
          className={prose ? "mt-3" : "mt-0.5"}
        />
      ) : resolvedPrompt ? (
        <ChatApprovalChoices
          options={resolvedPrompt.prompt.options}
          disabled={resolvedPrompt.disabled}
          selectedLabel={resolvedPrompt.selectedLabel}
          groupLabel={optionsGroupLabel}
          onSelect={onSelectOption}
        />
      ) : null}
      {unanswered ? <p role="alert" className="mt-2 text-2sm text-destructive">{t("chatAnswerError")}</p> : null}
      {failure ? <ReplyFailed failure={failure} onAskAgain={onAskAgain} className={prose ? "mt-3" : undefined} /> : null}
      {stopped && !isAnimating ? <Stopped className={prose ? "mt-2" : undefined} /> : null}
      {prose && !isAnimating && !signIn && !resolvedPrompt && !card
        ? surface === "chat" ? <MessageFoot text={prose} at={at} /> : <ChatCopy text={prose} className="mt-1 -ml-1.5" />
        : null}
    </div>
  );
}

/**
 * Read visible, idle conversations on focus and at the selected interval. A pending send waits for its own
 * answer, even when another tab or schedule also adds a reply. The stored and streamed copies have different ids.
 * One that is hidden behind another conversation (not `active`) reads only what it waits for, and marks nothing as read.
 * With `listed` it reads the end of each reply at once, for the list that says how it stands.
 */
function useHistoryRefresh(conversation: string | undefined, interval = HISTORY_REFRESH_MS, messages: UIMessage[], streaming: boolean, interrupted: InterruptedSend[], elsewhere: boolean,
  replied: React.RefObject<string | null>, approvalFollowUp: React.RefObject<string | null>, onGone: () => void, onRead: (history: ChatHistory | null) => void,
  { begun, active, listed }: { begun: boolean; active: boolean; listed: boolean }) {
  const latest = React.useRef(messages);
  const deferred = React.useRef(false);
  const wasStreaming = React.useRef(false);
  const previousInterval = React.useRef(interval);
  const wasActive = React.useRef(active);
  /** A reply ended and its end is not read yet. Leaving the conversation stops a read, and the next one makes up for it. */
  const unread = React.useRef(false);
  React.useEffect(() => { latest.current = messages; }, [messages]);
  const apply = React.useEffectEvent(onRead);
  const gone = React.useEffectEvent(onGone);

  React.useEffect(() => {
    // Read sign-in and approval follow-ups immediately. Only stored replies carry the card type.
    const finished = wasStreaming.current && !streaming;
    const finishedFollowUp = finished && approvalFollowUp.current && approvalFollowUp.current === replied.current;
    wasStreaming.current = streaming;
    if (finished && (listed || elsewhere)) unread.current = true;
    const returned = active && !wasActive.current;
    wasActive.current = active;
    if (!begun || (streaming && !interrupted.length)) return;
    let reading = false;
    const controller = new AbortController();
    let retry: number | undefined, rereads = REPLY_SAVE_READS;
    async function refresh() {
      if (reading || document.visibilityState !== "visible") return;
      reading = true;
      const shown = latest.current;
      const saving = replied.current;
      const url = historyUrl(conversation, [...interrupted.map(({ user }) => user.id), ...(saving ? [saving] : [])], !active);
      let history: ChatHistory | null = null;
      try {
        const response = await fetch(url, { cache: "no-store", signal: controller.signal });
        if (response.ok) history = await response.json() as ChatHistory;
        else if (response.status === 404) gone();
      } catch {
        // Confirmed deliveries keep polling through a temporary loss of connectivity.
      } finally {
        reading = false;
      }
      if (controller.signal.aborted) return;
      // Read before the reply on this page was saved: it would take that reply away.
      if (saving && history?.pending?.includes(saving) && rereads-- > 0) retry = window.setTimeout(() => void refresh(), 1_000);
      else if (latest.current === shown) {
        if (history) unread.current = false;
        apply(history);
      }
    }
    // Keep tracking earlier sends during a follow-up, and replace the transcript once its live stream ends.
    // A background reply can arrive with the final status, after the last history read.
    const ended = previousInterval.current > 0 && !interval;
    previousInterval.current = interval;
    if (ended || interrupted.length || deferred.current || finishedFollowUp || returned || unread.current) void refresh();
    deferred.current = streaming;
    const stop = () => {
      controller.abort();
      window.clearTimeout(retry);
    };
    if (!active && !interrupted.length) return stop;
    const pending = interrupted.length || elsewhere;
    const watch = (ms: number) => ms ? window.setInterval(() => void refresh(), ms) : undefined;
    let timer = watch(pending ? PENDING_REFRESH_MS : interval);
    // A sign-in link the person ignores stays the last reply.
    const slowDown = pending ? window.setTimeout(() => {
      window.clearInterval(timer);
      timer = watch(interval);
    }, MAX_REPLY_WAIT_MS) : undefined;
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      stop();
      window.clearTimeout(slowDown);
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [conversation, interval, streaming, interrupted, elsewhere, replied, approvalFollowUp, begun, active, listed]);
}

function AssistantAvatar({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn("shrink-0", className)}>
      <WakaMark className="size-7" />
    </span>
  );
}

const HINT_DISMISSED_KEY = "waka:chat-apps-hint-dismissed";

/**
 * A quiet, dismissible pointer to the chat apps this deployment has set up that the member hasn't linked yet.
 * Nothing when none is set up (admins find setup on Chat apps) or once dismissed in this browser.
 * Slack has no per-member link, so it counts whenever the team has connected its app.
 */
function ChatAppsHint({ chatApps }: { chatApps: ChatAppId[] }) {
  const { locale, t } = useLocale();
  const { channelViews, channelsReady, organizationId } = useDemo();
  const [dismissed, setDismissed] = React.useState(true);
  const telegramLinked = useOwnChatAppLinked(chatApps.includes("telegram") && organizationId ? `/api/orgs/${organizationId}/channels/telegram` : null);
  const imessageLinked = useOwnChatAppLinked(chatApps.includes("imessage") && organizationId ? `/api/orgs/${organizationId}/channels/imessage` : null);

  React.useEffect(() => {
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(HINT_DISMISSED_KEY);
    } catch {}
    const timer = window.setTimeout(() => setDismissed(stored === "1"));
    return () => window.clearTimeout(timer);
  }, []);

  if (dismissed || chatApps.length === 0) return null;
  if (chatApps.includes("whatsapp") && !channelsReady) return null;
  if (chatApps.includes("telegram") && telegramLinked === null) return null;
  if (chatApps.includes("imessage") && imessageLinked === null) return null;
  const whatsapp = channelViews.find((view) => view.platform === "whatsapp");
  const unlinked = chatApps.filter((app) =>
    app === "whatsapp" ? whatsapp?.phase !== "connected" : app === "telegram" ? telegramLinked === false : app === "imessage" ? imessageLinked === false : true,
  );
  if (unlinked.length === 0) return null;

  function dismiss() {
    setDismissed(true);
    try {
      window.localStorage.setItem(HINT_DISMISSED_KEY, "1");
    } catch {}
  }

  return (
    <div role="note" className="mx-auto mb-2.5 flex max-w-full items-center gap-2.5 rounded-2xl bg-muted py-1 pr-1 pl-3 text-[13px] text-muted-foreground">
      <span aria-hidden className="flex shrink-0 items-center gap-1">
        {unlinked.map((app) => <ChannelLogo key={app} id={app} className="size-4" />)}
      </span>
      <span className="min-w-0 flex-1">
        {t("chatAppsHint", { apps: listApps(unlinked, locale) })}{" "}
        <Link
          href={unlinked.length === 1 && unlinked[0] === "whatsapp" ? "/channels?connect=whatsapp" : "/channels"}
          className="font-medium whitespace-nowrap text-foreground underline-offset-4 hover:underline"
        >
          {t("navBots")} →
        </Link>
      </span>
      <button
        type="button"
        onClick={dismiss}
        aria-label={t("chatAppsHintDismiss")}
        className="flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <X aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}

/**
 * Whether the member linked their own account in a chat app whose status route answers `{ available, linked }`
 * (Telegram, iMessage). Null while unknown or when `path` is null.
 */
function useOwnChatAppLinked(path: string | null): boolean | null {
  const [linked, setLinked] = React.useState<{ path: string; linked: boolean } | null>(null);
  React.useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    fetch(path, { signal: controller.signal, cache: "no-store" })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
      .then((body: { available: boolean; linked: boolean }) => setLinked({ path, linked: !body.available || body.linked }))
      .catch(() => {
        // Unknown counts as linked: the hint never nags on a guess.
        if (!controller.signal.aborted) setLinked({ path, linked: true });
      });
    return () => controller.abort();
  }, [path]);
  return path && linked?.path === path ? linked.linked : null;
}

const APP_NAMES: Record<ChatAppId, string> = { whatsapp: "WhatsApp", telegram: "Telegram", imessage: "iMessage", slack: "Slack" };

function listApps(apps: ChatAppId[], locale: Locale) {
  const names = apps.map((app) => APP_NAMES[app]);
  // Chinese copy spaces Latin names by hand; Intl's Chinese list has no spaces.
  if (locale === "zh") return names.join(" 或 ");
  return new Intl.ListFormat(locale, { type: "disjunction" }).format(names);
}

/** A click on a card, not something the person wrote. */
function isAnswer(message: UIMessage) {
  return message.role === "user" && parseClickMessage(textOf(message)) !== null;
}

function isIntro(part: UIMessage["parts"][number]) {
  return part.type === "text" && part.text.trim() === WEB_CHAT_INTRO;
}

function rawText(message: UIMessage) {
  return message.parts.map((part) => (part.type === "text" ? part.text : "")).join("");
}

/** Who wrote a message, if it was someone else than the member who reads it. */
export function authorOf(message?: UIMessage) {
  return (message?.metadata as { author?: { memberId: string; name: string } } | undefined)?.author;
}

const timeOf = (message?: UIMessage) => (message?.metadata as { at?: string } | undefined)?.at;

export function textOf(message: UIMessage) {
  return message.role === "assistant" ? withoutNarration(rawText(message)) : rawText(message);
}
