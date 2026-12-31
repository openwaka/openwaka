"use client";

import * as React from "react";
import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { toast } from "sonner";

import { ChatMessages, ChatView, type ChatParts, type ChatPlace } from "@/components/chat-view";
import { GoalConversationFooter, useGoalChange, useGoalChatPolicy, useGoalConversation } from "@/components/goal-conversation";
import { GoalCapDialog } from "@/components/goal-dialogs";
import { PageLoadError } from "@/components/page-header";
import { SideChatShell, useSideChatSplit } from "@/components/side-chat-shell";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatGoalSource } from "@/components/unified-goal-shared";
import { useChatColumn } from "@/components/workbench-loading";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { goalRefreshInterval, useGoals, WATCH_GOAL } from "@/hooks/use-goals";
import { trackProductEvent } from "@/lib/analytics/product-client";
import type { OrgGoalChange } from "@/lib/api/real-client";
import { errorCopyKey } from "@/lib/error-copy";
import type { GoalDetail } from "@/lib/goals";
import { useLocale } from "@/lib/i18n";
import type { Locale } from "@/lib/locale";
import { LoadError, loadErrorText, orgResources, useOrgResource } from "@/lib/org-data";
import { isWebOriginatedGoal } from "@/lib/unified-goals";

type GoalSideChatContextValue = {
  goal: GoalDetail;
  busy: boolean;
  change: (...inputs: OrgGoalChange[]) => Promise<string | null>;
  refresh: () => Promise<unknown>;
  focusWaiting: boolean;
  focusNonce: number;
  sendingRef: React.RefObject<((kind: "message" | "answer") => void) | null>;
};

const GoalSideChatContext = React.createContext<GoalSideChatContextValue | null>(null);

const NO_POLL = { revalidateOnFocus: false, refreshInterval: 0 };

function formatSideChatAudience(goal: GoalDetail, locale: Locale, t: ReturnType<typeof useLocale>["t"]): string {
  if (goal.visibility === "org") return t("unifiedGoalsSideChatTeam");
  const people = goal.people ?? [];
  if (people.length === 0) return t("unifiedGoalsSideChatOnlyYou");
  const sep = locale === "zh" ? "、" : ", ";
  const list = goal.mine
    ? people.map((p) => p.name)
    : [goal.owner.name, ...people.map((p) => p.name)].filter((name, idx, arr) => Boolean(name) && arr.indexOf(name) === idx);
  if (list.length === 0) return t("unifiedGoalsSideChatOnlyYou");
  const shown = list.slice(0, 3).join(sep);
  const names = list.length > 3 ? `${shown} +${list.length - 3}` : shown;
  return t("unifiedGoalsSideChatPeople", { names });
}

/**
 * Right-side discussion panel for an existing web-initiated goal (PRD C1–C4, C8, C10, C12).
 * Reuses `ChatView` via `ChatPlace` and shares conversation logic with `GoalPane` via `goal-conversation.tsx`,
 * coordinating a single SWR refresh when the Goal Detail Modal is open for the same goal.
 */
export function GoalSideChat({
  goalId,
  focusWaiting,
  focusNonce,
  sameGoalModalOpen,
  onOpenGoalModal,
  onClose,
  onGoalUpdated,
  onReplaced,
}: {
  goalId: string;
  focusWaiting: boolean;
  focusNonce: number;
  /** True only when the Goal Detail Modal is currently open for this exact same `goalId` (avoids duplicate polling). */
  sameGoalModalOpen: boolean;
  onOpenGoalModal: (goalId: string) => void;
  onClose: () => void;
  onGoalUpdated: () => Promise<unknown>;
  onReplaced: (newGoalId: string) => void;
}) {
  const { t, locale } = useLocale();
  const { orgId } = useWorkbenchOrg();

  const { data, error, reload } = useOrgResource(
    orgId ? orgResources.goal(orgId, goalId) : null,
    sameGoalModalOpen ? NO_POLL : WATCH_GOAL,
  );
  const goal = data?.goal as GoalDetail | undefined;

  const replacedBy = goal?.replacedBy && goal.replacedBy !== goalId ? goal.replacedBy : null;
  React.useEffect(() => {
    if (replacedBy) onReplaced(replacedBy);
  }, [onReplaced, replacedBy]);

  const notFound = error instanceof LoadError && error.status === 404;

  if (notFound) {
    return (
      <SideChatShell
        title={t("goalsNotFoundTitle")}
        onClose={onClose}
        closeLabel={t("unifiedGoalsSideChatClose")}
        backLabel={t("unifiedGoalsSideChatBack")}
        ariaLabel={t("unifiedGoalsSideChatRegion")}
      >
        <div className="p-6">
          <p className="text-sm text-muted-foreground">{t("goalsNotFoundDesc")}</p>
          <div className="mt-4">
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              {t("close")}
            </Button>
          </div>
        </div>
      </SideChatShell>
    );
  }

  if (!goal || replacedBy) {
    if (error) {
      return (
        <SideChatShell
          title={t("navGoals")}
          onClose={onClose}
          closeLabel={t("unifiedGoalsSideChatClose")}
          backLabel={t("unifiedGoalsSideChatBack")}
          ariaLabel={t("unifiedGoalsSideChatRegion")}
        >
          <div className="p-6">
            <PageLoadError error={loadErrorText(error)} onRetry={() => void reload()} />
          </div>
        </SideChatShell>
      );
    }
    return (
      <SideChatShell
        title={<Skeleton className="h-4 w-40" />}
        subtitle={<Skeleton className="mt-1 h-3 w-24" />}
        onClose={onClose}
        closeLabel={t("unifiedGoalsSideChatClose")}
        backLabel={t("unifiedGoalsSideChatBack")}
        ariaLabel={t("unifiedGoalsSideChatRegion")}
      >
        <div aria-busy="true" className="flex flex-1 flex-col gap-4 p-5">
          <Skeleton className="h-12 w-3/4 rounded-xl" />
          <Skeleton className="ml-auto h-10 w-1/2 rounded-xl" />
          <Skeleton className="h-16 w-4/5 rounded-xl" />
        </div>
      </SideChatShell>
    );
  }

  // Non-web goals (Slack / Teams) never open web chat in the right panel; offer their originating link or full page.
  if (!isWebOriginatedGoal(goal)) {
    const sourceLabel = formatGoalSource(goal.source) ?? (goal.app === "slack" ? "Slack" : "Teams");
    return (
      <SideChatShell
        title={goal.title}
        subtitle={t("unifiedGoalsFromSource", { source: sourceLabel })}
        onTitleClick={sameGoalModalOpen ? undefined : () => onOpenGoalModal(goal.id)}
        titleButtonLabel={t("unifiedGoalsSideChatOpenGoal")}
        onClose={onClose}
        closeLabel={t("unifiedGoalsSideChatClose")}
        backLabel={t("unifiedGoalsSideChatBack")}
        ariaLabel={t("unifiedGoalsSideChatRegion")}
      >
        <div className="space-y-4 p-6">
          <p className="text-sm text-muted-foreground">
            {t("unifiedGoalsSideChatExternalNotice", { source: sourceLabel })}
          </p>
          <div className="flex flex-wrap gap-2">
            {goal.app === "slack" && goal.slackUrl ? (
              <a
                href={goal.slackUrl}
                target="_blank"
                rel="noreferrer"
                className={buttonVariants({ variant: "default", size: "sm" })}
              >
                {t("unifiedGoalsActionDiscussSlack")}
                <ExternalLink aria-hidden className="size-3.5" />
              </a>
            ) : (
              <Link
                href={`/goals/${encodeURIComponent(goal.id)}`}
                className={buttonVariants({ variant: "default", size: "sm" })}
              >
                {t("unifiedGoalsActionDiscuss")}
              </Link>
            )}
          </div>
        </div>
      </SideChatShell>
    );
  }

  return (
    <SideChatShell
      title={goal.title}
      subtitle={formatSideChatAudience(goal, locale, t)}
      onTitleClick={sameGoalModalOpen ? undefined : () => onOpenGoalModal(goal.id)}
      titleButtonLabel={t("unifiedGoalsSideChatOpenGoal")}
      onClose={onClose}
      closeLabel={t("unifiedGoalsSideChatClose")}
      backLabel={t("unifiedGoalsSideChatBack")}
      ariaLabel={t("unifiedGoalsSideChatRegion")}
    >
      <GoalSideChatTalk
        orgId={orgId!}
        goal={goal}
        focusWaiting={focusWaiting}
        focusNonce={focusNonce}
        reloadGoal={reload}
        onGoalUpdated={onGoalUpdated}
      />
    </SideChatShell>
  );
}

const SideChatConversation = (chat: ChatParts) => <GoalSideChatPane chat={chat} />;

function GoalSideChatTalk({
  orgId,
  goal,
  focusWaiting,
  focusNonce,
  reloadGoal,
  onGoalUpdated,
}: {
  orgId: string;
  goal: GoalDetail;
  focusWaiting: boolean;
  focusNonce: number;
  reloadGoal: () => Promise<unknown>;
  onGoalUpdated: () => Promise<unknown>;
}) {
  const { t } = useLocale();
  const split = useSideChatSplit();
  const { reload: reloadList } = useGoals();
  const { busy, change } = useGoalChange(orgId, goal.id, reloadGoal, onGoalUpdated);
  const { guest, colleague, closed, placeholder } = useGoalChatPolicy(goal, { focusWaiting });
  const sendingRef = React.useRef<GoalSideChatContextValue["sendingRef"]["current"]>(null);

  const refresh = React.useCallback(
    () => Promise.all([reloadGoal().catch(() => undefined), reloadList().catch(() => undefined), onGoalUpdated().catch(() => undefined)]),
    [onGoalUpdated, reloadGoal, reloadList],
  );

  const contextValue = React.useMemo<GoalSideChatContextValue>(
    () => ({ goal, busy, change, refresh, focusWaiting, focusNonce, sendingRef }),
    [busy, change, focusNonce, focusWaiting, goal, refresh],
  );

  if (!goal.conversation) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">
        {t("unifiedGoalsSideChatEmpty")}
      </div>
    );
  }

  const place: ChatPlace = {
    conversation: goal.conversation,
    docked: split,
    Layout: SideChatConversation,
    loading: (
      <div aria-busy="true" className="flex flex-1 flex-col gap-4 p-5">
        <Skeleton className="h-12 w-3/4 rounded-xl" />
        <Skeleton className="ml-auto h-10 w-1/2 rounded-xl" />
      </div>
    ),
    failed: (retry) => (
      <div className="p-5">
        <PageLoadError message={t("chatLoadError")} onRetry={retry} />
      </div>
    ),
    placeholder,
    historyInterval: goalRefreshInterval(goal),
    onRefused: refresh,
    guest,
    colleague,
    closed,
    onSend: (kind) => {
      sendingRef.current?.(kind);
    },
  };

  return (
    <GoalSideChatContext.Provider value={contextValue}>
      <ChatView key={goal.conversation} chatApps={[]} place={place} />
    </GoalSideChatContext.Provider>
  );
}

function GoalSideChatPane({ chat }: { chat: ChatParts }) {
  const ctx = React.useContext(GoalSideChatContext)!;
  const { goal, busy, change, focusWaiting, focusNonce, sendingRef } = ctx;
  const { t } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const rootRef = React.useRef<HTMLDivElement>(null);
  const [acceptCapOpen, setAcceptCapOpen] = React.useState(false);

  const {
    capped, owner, openPrompt, working, asked, mayAnswer, behind, written, shown, above, note, hasFooter, waitingMessageId,
  } = useGoalConversation({ goal, chat, refresh: ctx.refresh });

  const highlightedId = focusWaiting ? waitingMessageId : null;

  // Focus the composer once when arriving from a waiting prompt (PRD C3, E14).
  const focusedKeyRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!focusWaiting || !highlightedId) return;
    const key = `${goal.id}:${highlightedId}:${focusNonce}`;
    if (focusedKeyRef.current === key) return;
    const textarea = rootRef.current?.querySelector<HTMLTextAreaElement>('textarea[name="message"]');
    if (!textarea) return;
    focusedKeyRef.current = key;
    window.requestAnimationFrame(() => {
      textarea.focus({ preventScroll: true });
    });
  }, [focusNonce, focusWaiting, goal.id, highlightedId]);

  React.useLayoutEffect(() => {
    sendingRef.current = (kind) => {
      if (mayAnswer && (openPrompt >= 0 || asked)) {
        const approval = openPrompt >= 0 ? chat.prompts[openPrompt]!.prompt.kind === "approval" : goal.approval;
        trackProductEvent("waka_goal_answered", {
          org_id: orgId,
          kind: approval ? "approval" : "question",
          method: kind === "answer" ? "button" : "message",
          by: owner ? "participant" : "owner",
        });
      }
    };
  });

  const act = async (...inputs: OrgGoalChange[]) => {
    const code = await change(...inputs);
    if (code) toast.error(t(errorCopyKey(code)));
    return code;
  };
  const accept = async () => {
    const code = await change({ action: "accept" });
    if (code === "goal_cap_too_low") setAcceptCapOpen(true);
    else if (code) toast.error(t(errorCopyKey(code)));
  };
  const resume = async () => {
    const code = await change({ action: "resume" });
    if (code) toast.error(t(errorCopyKey(code)));
  };
  const raise = async (capCredits: number) => {
    const code = await change({ action: "cap", capCredits });
    if (code === "not_found") toast.error(t(errorCopyKey(code)));
    return code;
  };

  const isEmpty = shown.length === 0 && !working && !note && !goal.offer && !goal.takeOver && written.length === 0;
  const split = useSideChatSplit();
  const mainChatColumn = useChatColumn();
  const columnClass = split ? "px-4" : mainChatColumn;

  return (
    <div ref={rootRef} className="relative flex min-h-0 flex-1 flex-col" {...chat.drop}>
      {chat.dropping}
      {isEmpty ? (
        <div className="flex min-h-0 flex-1 items-center justify-center px-6 text-center">
          <p className="text-sm text-muted-foreground">{t("unifiedGoalsSideChatEmpty")}</p>
        </div>
      ) : (
        <ChatMessages
          {...chat}
          surface="goal"
          column={columnClass}
          label={goal.title}
          messages={shown.map(({ message }) => message)}
          prompts={shown.map(({ prompt }) => prompt)}
          waiting={chat.waiting && !behind}
          before={above}
          highlightedMessageId={highlightedId}
          focusMessageNonce={focusNonce}
        >
          {hasFooter ? (
            <GoalConversationFooter
              goal={goal}
              note={note}
              owner={owner}
              capped={capped}
              busy={busy}
              onRaise={raise}
              onResume={() => void resume()}
              onAccept={() => void accept()}
              onEndOffer={() => void act({ action: "offer", memberId: null })}
              resumeClassName="mt-3"
            />
          ) : null}
        </ChatMessages>
      )}
      <div className={split ? "shrink-0 px-4 pb-4" : `${mainChatColumn} shrink-0 pb-4`}>
        {chat.composer}
      </div>
      {goal.credits ? (
        <GoalCapDialog
          open={acceptCapOpen}
          credits={{ used: 0, cap: goal.credits.cap }}
          busy={busy}
          onClose={() => setAcceptCapOpen(false)}
          onSave={(capCredits) => change({ action: "accept", capCredits })}
        />
      ) : null}
    </div>
  );
}
