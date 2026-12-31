"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { cn } from "cn";
import type { UIMessage } from "ai";

import { authorOf, ChatView, historyUrl, type ChatParts, type ChatPlace } from "@/components/chat-view";
import { GoalHeader, GoalPageContext, GoalPane, type GoalPageValue } from "@/components/goal-pane";
import { goalEnded, goalRests } from "@/components/goal-parts";
import { PageLoadError } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { GoalPaneSkeleton } from "@/components/workbench-loading";
import { useGoals } from "@/hooks/use-goals";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { changeOrgGoal, type OrgGoalChange } from "@/lib/api/real-client";
import { errorCopyKey } from "@/lib/error-copy";
import { endGoalDraft, goalDraft, isGoalConversation, keepDraft, startOver } from "@/lib/goal-draft";
import type { GoalDetail } from "@/lib/goals";
import { useLocale } from "@/lib/i18n";
import { LoadError, loadErrorText, orgResources, useOrgResource } from "@/lib/org-data";

const GoalConversation = (chat: ChatParts) => <GoalPane chat={chat} />;

/** The reply stream covers only the current send. Follow background checks while the page is visible. */
function refreshInterval(goal: GoalDetail | undefined) {
  if (goal && goalEnded(goal)) return 0;
  // A Slack read can ask Slack to verify access.
  return goal?.app === "slack" || goal?.state === "paused" ? 30_000 : 5_000;
}

const WATCH = {
  revalidateOnFocus: true,
  refreshInterval: (data?: Record<string, unknown>) => refreshInterval(data?.goal as GoalDetail | undefined),
};

/** The page of one goal, with its conversation. A goal from Slack has its conversation there, so others get the overview. */
export function GoalView({ goalId }: { goalId: string }) {
  const { orgId } = useWorkbenchOrg();
  return orgId ? <GoalById key={`${orgId}:${goalId}`} orgId={orgId} goalId={goalId} /> : <GoalPaneSkeleton />;
}

function GoalById({ orgId, goalId }: { orgId: string; goalId: string }) {
  const { t } = useLocale();
  const router = useRouter();
  const { unifiedGoals } = useWorkbenchOrg();
  const { data, error, reload } = useOrgResource(orgResources.goal(orgId, goalId), { revalidateOnFocus: true });
  const goal = data?.goal as GoalDetail | undefined;
  const replacedBy = unifiedGoals && goal?.replacedBy && goal.replacedBy !== goalId ? goal.replacedBy : null;
  React.useEffect(() => {
    if (replacedBy) router.replace(`/goals/${encodeURIComponent(replacedBy)}`);
  }, [replacedBy, router]);
  if (replacedBy) return <GoalPaneSkeleton />;
  if (error instanceof LoadError && error.status === 404) {
    return (
      <GoalFrame>
        <h1 className="text-2.5xl leading-9 font-semibold tracking-[-0.01em]">{t("goalsNotFoundTitle")}</h1>
        <p className="mt-2 text-md text-muted-foreground">{t("goalsNotFoundDesc")}</p>
        <Link href="/goals" className={cn(buttonVariants({ variant: "outline" }), "mt-5")}>{t("goalsBack")}</Link>
      </GoalFrame>
    );
  }
  if (!goal) {
    if (!error) return <GoalPaneSkeleton />;
    return <GoalFrame><PageLoadError message={t("syncError", { error: t(errorCopyKey(loadErrorText(error))) })} onRetry={() => void reload()} /></GoalFrame>;
  }
  return <GoalTalk orgId={orgId} conversation={goal.conversation} goalId={goalId} />;
}

/** The talk about a new goal. When it starts, the address becomes the goal's and the conversation stays where it is. */
export function NewGoalView({ inline = false }: { inline?: boolean }) {
  const { orgId } = useWorkbenchOrg();
  const router = useRouter();
  const pathname = usePathname();
  // Going back to a goal that started here brings back this page, under the address of the goal.
  const [startedId] = React.useState(() => /^\/goals\/(?!new$)([^/]+)$/.exec(pathname)?.[1]);
  // Activity links to the talk whose plan waits, also when it began on another device.
  const talk = useSearchParams().get("talk");
  const { data } = useGoals();
  // Teams without goals in web chat have nothing to begin here.
  const off = !startedId && !inline && data?.webGoals === false;
  React.useEffect(() => {
    if (off) router.replace("/goals");
  }, [off, router]);
  if (startedId) return <GoalView goalId={startedId} />;
  if (!orgId || off) return <GoalPaneSkeleton draft />;
  return <NewGoal key={orgId} orgId={orgId} inline={inline} linked={isGoalConversation(talk) ? talk : null} />;
}

function NewGoal({ orgId, inline, linked }: { orgId: string; inline: boolean; linked: string | null }) {
  const { t } = useLocale();
  const router = useRouter();
  const { unifiedGoals } = useWorkbenchOrg();
  const { reload: reloadList } = useGoals();
  const [conversation, setConversation] = React.useState(() => linked ?? goalDraft(orgId));
  const [goalId, setGoalId] = React.useState<string | null>(null);
  const opened = React.useRef(false);
  const again = () => {
    opened.current = false;
    if (linked) window.history.replaceState(null, "", "/goals/new");
    setConversation(startOver(orgId));
  };
  const startAgain = () => {
    again();
    // Nobody finds the dropped talk again, so nothing goes on waiting there.
    const drop = () => void fetch(historyUrl(conversation), { method: "DELETE" }).catch(() => undefined);
    toast(t("goalsStartedOver"), {
      action: { label: t("skillsUndo"), onClick: () => {
        keepDraft(orgId, conversation);
        setConversation(conversation);
      } },
      onAutoClose: drop,
      onDismiss: drop,
    });
  };
  return (
    <GoalTalk
      key={conversation}
      orgId={orgId}
      conversation={conversation}
      goalId={goalId}
      inline={inline}
      onStartOver={startAgain}
      onHistory={(history, messages) => {
        const first = !opened.current;
        opened.current = true;
        // The goal started in another tab or as this page was left, so a new goal is another talk. A link leads to the goal instead.
        if (first && history.goalId && conversation !== linked) return again();
        if (first && !history.goalId) trackProductEvent("waka_goal_draft_opened", { org_id: orgId, resumed: messages > 0 });
        if (!history.goalId || goalId) return;
        endGoalDraft(orgId, conversation);
        if (unifiedGoals) {
          setGoalId(history.goalId);
          void reloadList().catch(() => undefined);
          router.replace(`/goals?new=${encodeURIComponent(history.goalId)}`);
          return;
        }
        window.history.replaceState(null, "", `/goals/${history.goalId}`);
        setGoalId(history.goalId);
      }}
    />
  );
}

/** A goal with its conversation, or the talk before there is one. A goal from Slack has none here. */
function GoalTalk({ orgId, conversation, goalId, inline = false, onStartOver, onHistory }: {
  orgId: string; conversation?: string; goalId: string | null; inline?: boolean;
  onStartOver?: () => void; onHistory?: (history: { goalId?: string }, messages: number) => void;
}) {
  const { t } = useLocale();
  const { data, reload } = useOrgResource(goalId ? orgResources.goal(orgId, goalId) : null, WATCH);
  const goal = data?.goal as GoalDetail | undefined ?? null;
  const { reload: reloadList } = useGoals();
  const { busy, change } = useGoalChange(orgId, goalId, reload);
  const sendingRef = React.useRef<GoalPageValue["sendingRef"]["current"]>(null);
  const sent = React.useRef(false);
  const guest = !!goal && !goal.mine;
  const people = goal?.people;
  const colleague = React.useCallback((message: UIMessage) => {
    const author = authorOf(message);
    return message.role === "user" && (guest ? !author || !!people?.some(({ memberId }) => memberId === author.memberId) : !!author);
  }, [guest, people]);

  // An answer that comes after the person went to another page must not change the address there.
  const here = React.useRef(true);
  React.useEffect(() => {
    here.current = true;
    return () => { here.current = false; };
  }, []);
  async function look() {
    const response = await fetch(historyUrl(conversation), { cache: "no-store" }).catch(() => null);
    const history = response?.ok ? await response.json() : null;
    if (history && here.current) heard(history);
    return history?.goalId;
  }
  const refresh = () => Promise.all([goalId ? reload().catch(() => undefined) : look(), reloadList().catch(() => undefined)]);
  async function refused(click?: boolean) {
    const [found] = await refresh();
    // The talk was dropped in another tab, and nothing in it says why its plan takes no answer.
    if (click && !goalId && !found && here.current) toast.error(t("errorConflict"));
  }
  function heard(history: { goalId?: string; messages?: unknown[] }) {
    const messages = history.messages?.length ?? 0;
    if (messages) sent.current = true;
    onHistory?.(history, messages);
  }

  const page: GoalPageValue = {
    goal, busy, change, inline, sendingRef, startOver: goalId ? undefined : onStartOver, refresh,
  };
  const place: ChatPlace | null = conversation ? {
    conversation,
    Layout: GoalConversation,
    loading: <GoalPaneSkeleton draft={!goalId} inline={inline} />,
    failed: (retry) => <GoalFrame title={goal?.title}><PageLoadError message={t("chatLoadError")} onRetry={retry} /></GoalFrame>,
    placeholder: (approval) => t(approval && !(goal && goalRests(goal)) ? "goalsChangePlaceholder" : "chatPlaceholder"),
    onHistory: heard,
    historyInterval: goal ? refreshInterval(goal) : undefined,
    onRefused: refused,
    guest,
    colleague,
    closed: !guest ? null : goal.takeOver ? t("goalsClosedLeft") : goalEnded(goal) ? t("goalsClosedEnded") : goal.access === "team" ? t("goalsClosedTeam", { name: goal.owner.name }) : goal.state === "paused" ? t("goalsClosedPaused", { name: goal.owner.name }) : null,
    onSend: (kind) => {
      sendingRef.current?.(kind);
      if (goalId || sent.current) return;
      sent.current = true;
      trackProductEvent("waka_goal_draft_started", { org_id: orgId });
    },
  } : null;
  return (
    <GoalPageContext.Provider value={page}>
      {place ? <ChatView chatApps={[]} place={place} /> : goal ? <GoalPane /> : <GoalPaneSkeleton />}
    </GoalPageContext.Provider>
  );
}

function useGoalChange(orgId: string, goalId: string | null, reload: () => Promise<unknown>) {
  const router = useRouter();
  const { reload: reloadList } = useGoals();
  const [busy, setBusy] = React.useState(false);
  const change = async (...inputs: OrgGoalChange[]): Promise<string | null> => {
    setBusy(true);
    let refused: string | null = null;
    for (const input of inputs) {
      const { status, body } = await changeOrgGoal(orgId, goalId!, input);
      if (status === 200) {
        // Whoever takes a goal over goes on in the new one.
        if (typeof body.goalId === "string") router.push(`/goals/${body.goalId}`);
        continue;
      }
      refused = typeof body.error === "string" ? body.error : `HTTP ${status}`;
      break;
    }
    // A refusal means the goal changed elsewhere, so show its state either way.
    await reload().catch(() => undefined);
    void reloadList().catch(() => undefined);
    setBusy(false);
    return refused;
  };
  return { busy, change };
}

/** The goal page's frame around something short: an error, or a goal that is not there. */
function GoalFrame({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <div className="@container/pane">
      <GoalHeader title={title} scrolled={false} />
      <div className="mx-auto w-full max-w-[752px] px-8 pt-8 pb-12 @max-[640px]/pane:px-4">{children}</div>
    </div>
  );
}
