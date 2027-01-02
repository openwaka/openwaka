"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronDown, ChevronLeft, ChevronRight, Ellipsis, ExternalLink, Pause, Play, Square, UserRound } from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";

import { ChatMessages, type ChatParts } from "@/components/chat-view";
import { GoalConversationFooter, useGoalConversation, useGoalStartingPoll } from "@/components/goal-conversation";
import { GoalCapDialog, GoalHandoverDialog, GoalPeopleDialog, GoalPeopleRemoveDialog, GoalShareDialog, GoalStopDialog } from "@/components/goal-dialogs";
import {
  Glide, GOAL_NOW, GoalBadge, GoalCredits, GoalLink, GoalRoute, GoalTrack, GoalWatches, goalEnded, useGoalWhen,
} from "@/components/goal-parts";
import { PersonAvatar } from "@/components/person-avatar";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { isOrgAdminRole } from "@/lib/api/org-role";
import type { OrgGoalChange } from "@/lib/api/real-client";
import { isTeamPlaceholderEmail } from "@/lib/auth/placeholder-email";
import { errorCopyKey } from "@/lib/error-copy";
import type { GoalDetail } from "@/lib/goals";
import { useLocale } from "@/lib/i18n";
import type { Locale } from "@/lib/locale";
import { orgResources, useOrgResource } from "@/lib/org-data";

/** What the page around the conversation knows. The conversation itself lays out inside it (ChatPlace). */
export type GoalPageValue = {
  /** Null while its plan is still being worked out. */
  goal: GoalDetail | null;
  busy: boolean;
  /** Makes the changes one after another until one is refused. Returns the error code, or null once the page shows them all. */
  change: (...inputs: OrgGoalChange[]) => Promise<string | null>;
  /** Reads the goal again, or looks whether the conversation has started one. */
  refresh: () => Promise<unknown>;
  /** On the empty list, where the question stands without the page's own header. */
  inline?: boolean;
  /** Drops the talk about a goal that has not started. */
  startOver?: () => void;
  /** Hears what the member sends, before it is sent. */
  sendingRef: React.RefObject<((kind: "message" | "answer") => void) | null>;
};
export const GoalPageContext = React.createContext<GoalPageValue | null>(null);

function useScrolled() {
  return React.useSyncExternalStore(
    (listen) => {
      window.addEventListener("scroll", listen, { passive: true });
      return () => window.removeEventListener("scroll", listen);
    },
    () => window.scrollY > 4,
    () => false,
  );
}

type Audience = "personal" | "people" | "org";

/** Up to three names, then how many more. */
function shortNames(people: readonly { name: string }[], locale: Locale) {
  const names = people.slice(0, 3).map(({ name }) => name).join(locale === "zh" ? "、" : ", ");
  return people.length > 3 ? `${names} +${people.length - 3}` : names;
}

const SEE = "grid grid-cols-[12px_minmax(0,1fr)] gap-x-4";

/** Who can read the goal. Each choice says what others see. */
function GoalAudience({ goal, busy, onChoose, onPeople }: { goal: GoalDetail; busy: boolean; onChoose: (audience: Audience) => void; onPeople: () => void }) {
  const { t, locale } = useLocale();
  const { orgId, role } = useWorkbenchOrg();
  const name = React.useId();
  const people = goal.people ?? [];
  const { data } = useOrgResource(orgId && !people.length ? orgResources.members(orgId) : null);
  // Nobody to choose yet: whoever may invite gets there from here.
  const alone = !people.length && Array.isArray(data?.members) && (data.members as { user: { email: string } }[]).filter(({ user }) => !isTeamPlaceholderEmail(user.email)).length < 2;
  const value: Audience = goal.visibility === "org" ? "org" : people.length ? "people" : "personal";
  const all = [
    { audience: "personal", title: t("goalsSeeMe"), text: t("goalsSeeMeDesc") },
    { audience: "people", title: t("goalsSeePeople"), text: t(goalEnded(goal) ? "goalsSeePeopleEnded" : "goalsSeePeopleDesc") },
    { audience: "org", title: t("goalsSeeTeam"), text: t("goalsSeeTeamDesc") },
  ] as const;
  const shown = all.filter(({ audience }) => audience !== "people" || !alone || role === "admin");
  const names = people.length ? (
    <p className="col-start-2 mt-1 text-2sm break-words">
      {value === "org" && !goalEnded(goal) ? t("goalsSeePeopleToo", { names: shortNames(people, locale) }) : shortNames(people, locale)}
      {" "}
      <GoalLink disabled={busy} onClick={onPeople}>{t("goalsPeopleChange")}</GoalLink>
    </p>
  ) : null;
  return (
    <div className="mt-6 border-t border-divider-subtle pt-6 dark:border-border">
      <fieldset aria-disabled={busy || undefined} className="text-sm">
        <legend className="mb-3 text-2sm font-medium text-muted-foreground">{t("goalsSee")}</legend>
        <div className="grid gap-3">
          {shown.map(({ audience, title, text }) => {
            if (audience === "people" && alone) return (
              <div key={audience} className={SEE}>
                <span aria-hidden className="mt-1 size-3 rounded-full border-2 border-input-hover" />
                <span className="min-w-0">
                  <span className="block text-muted-foreground">{title}</span>
                  <Link href="/members" className="rounded-xs text-2sm text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">{t("goalsSeePeopleNone")}</Link>
                </span>
              </div>
            );
            return (
              <div key={audience}>
                <label className={cn(SEE, "group/see")}>
                  <input
                    type="radio"
                    name={name}
                    value={audience}
                    checked={audience === value}
                    // Turned off it would lose the focus while the change is on its way.
                    onChange={() => { if (!busy) onChoose(audience); }}
                    className="mt-1 size-3 appearance-none rounded-full border-2 border-input-hover transition-colors duration-150 group-hover/see:border-subtle-foreground checked:border-4 checked:border-foreground group-hover/see:checked:border-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  />
                  <span className="min-w-0">
                    <span className={cn("block", audience === value ? "font-medium" : "text-muted-foreground")}>{title}</span>
                    <span className="block text-2sm text-pretty text-muted-foreground">{text}</span>
                  </span>
                </label>
                {audience === value && names ? <div className={SEE}>{names}</div> : null}
              </div>
            );
          })}
        </div>
      </fieldset>
    </div>
  );
}

/** What someone the owner chose sees there: who else reads along. */
function GoalReaders({ goal }: { goal: GoalDetail }) {
  const { t, locale } = useLocale();
  const id = React.useId();
  return (
    <section aria-labelledby={id} className="mt-6 border-t border-divider-subtle pt-6 text-sm dark:border-border">
      <h2 id={id} className="mb-3 text-2sm font-medium text-muted-foreground">{t("goalsSee")}</h2>
      <p className="break-words">{new Intl.ListFormat(locale).format([goal.owner, ...goal.people ?? []].map(({ name }) => name))}</p>
      <p className="text-2sm text-pretty text-muted-foreground">{t(goalEnded(goal) ? "goalsSeePeopleEnded" : "goalsSeePeopleDesc")}</p>
      {goal.visibility === "org" ? <><p className="mt-3">{t("goalsSeeTeam")}</p><p className="text-2sm text-pretty text-muted-foreground">{t("goalsSeeTeamDesc")}</p></> : null}
    </section>
  );
}

/** A finger needs a taller button. */
const ACT = "@max-[640px]/pane:h-10";
/** Centered 688px reading column inside the full-width conversation scroller, keeping the scrollbar at the pane edge. */
const GOAL_COLUMN = "mx-auto w-full max-w-[752px] px-8 @max-[900px]/pane:px-6 @max-[640px]/pane:px-4";

/** A goal, or the talk about a new one: the conversation in the middle, its plan and credits beside it. */
export function GoalPane({ chat = null }: { chat?: ChatParts | null }) {
  const page = React.useContext(GoalPageContext)!;
  const { goal, busy, change, sendingRef } = page;
  const { t } = useLocale();
  const { orgId, role } = useWorkbenchOrg();
  const when = useGoalWhen();
  const pageScrolled = useScrolled();
  const [scrolled, setScrolled] = React.useState(false);
  const [unfolded, setUnfolded] = React.useState(false);
  const [dialog, setDialog] = React.useState<"stop" | "cap" | "share" | "people" | "alone" | "remove" | "handover" | "handover-people" | "accept" | null>(null);
  const [facts, setFacts] = React.useState(false);
  const root = React.useRef<HTMLDivElement>(null);
  const moveFocus = React.useRef(false);

  const web = goal ? goal.app === "web" : true;
  /** What others see of a goal in Slack: how far it is and what came of it. The conversation is there. */
  const report = Boolean(goal?.access === "team" && !goal.takeOver && !web);
  const {
    ended, capped, owner, reader, prompts, openPrompt, working, turn, asked, mayAnswer, behind, shown, above, note, hasFooter,
  } = useGoalConversation({ goal, chat, refresh: page.refresh, report });

  const messages = chat?.messages ?? [];
  const starting = useGoalStartingPoll({ goal, prompts, working, refresh: page.refresh });

  React.useLayoutEffect(() => {
    sendingRef.current = (kind) => {
      if (goal && mayAnswer && (openPrompt >= 0 || asked)) {
        const approval = openPrompt >= 0 ? chat!.prompts[openPrompt]!.prompt.kind === "approval" : goal.approval;
        trackProductEvent("waka_goal_answered", { org_id: orgId, kind: approval ? "approval" : "question", method: kind === "answer" ? "button" : "message", by: owner ? "participant" : "owner" });
      }
      if (kind === "answer") moveFocus.current = true;
    };
  });

  // The button someone pressed is gone after it. Go to what the goal says at the end, else to the conversation.
  React.useEffect(() => {
    if (!moveFocus.current || working) return;
    moveFocus.current = false;
    if (document.activeElement !== document.body) return;
    const log = root.current?.querySelector<HTMLElement>("[role=log]");
    (log?.querySelector<HTMLElement>("[data-chat-end]") ?? log)?.focus({ preventScroll: true });
  }, [working, goal?.state, goal?.offer?.name]);

  // The first message opens the conversation, and its message box takes over.
  const talking = !!goal || messages.length > 0 || !!chat?.waiting;
  const started = React.useRef(talking);
  React.useEffect(() => {
    if (talking && !started.current) root.current?.querySelector<HTMLElement>("textarea[name=message]")?.focus({ preventScroll: true });
    started.current = talking;
  }, [talking]);

  // The talk that began on the empty list gets the address of a new goal.
  React.useEffect(() => {
    if (page.inline && !goal && talking) window.history.replaceState(null, "", "/goals/new");
  }, [page.inline, goal, talking]);

  const act = async (...inputs: OrgGoalChange[]) => {
    if (["stop", "pause", "resume", "offer"].includes(inputs[0]!.action)) moveFocus.current = true;
    const code = await change(...inputs);
    if (code) toast.error(t(errorCopyKey(code)));
    return code;
  };
  /** People the owner chose take the place of the whole team. */
  const share = async (memberIds: string[]) => {
    if (!memberIds.length) {
      setDialog("remove");
      return null;
    }
    const replaces = goal!.visibility === "org" && !goal!.people?.length;
    const code = await change({ action: "people", memberIds }, ...(replaces ? [{ action: "visibility", visibility: "personal" } as const] : []));
    if (!code) setDialog(dialog === "handover-people" ? "handover" : null);
    return code;
  };
  const offer = async (memberId: string) => {
    moveFocus.current = true;
    const code = await change({ action: "offer", memberId });
    if (!code) setDialog(null);
    return code;
  };
  /** The page goes on to the new goal. Without credits left it asks for a cap first. */
  const accept = async () => {
    const code = await change({ action: "accept" });
    if (code === "goal_cap_too_low") setDialog("accept");
    else if (code) toast.error(t(errorCopyKey(code)));
  };
  /** Resume a paused goal; if a late charge crossed the cap while paused, open the cap dialog to raise and resume. */
  const resume = async () => {
    moveFocus.current = true;
    const code = await change({ action: "resume" });
    if (code === "goal_cap_too_low") setDialog("cap");
    else if (code) toast.error(t(errorCopyKey(code)));
  };
  const raise = async (capCredits: number) => {
    const code = await change({ action: "cap", capCredits });
    // The page of a goal that is gone takes the form with it.
    if (code === "not_found") toast.error(t(errorCopyKey(code)));
    return code;
  };
  const see = (audience: Audience) => {
    const chosen = goal!.people?.length;
    if (audience === "org") setDialog("share");
    else if (audience === "people" && !chosen) setDialog("people");
    else if (audience === "personal" && chosen) setDialog("alone");
    else void act({ action: "visibility", visibility: "personal" });
  };

  const plan = goal?.plan ?? [];
  const step = plan.findIndex(({ done }) => !done);
  const tick = goal && !ended ? goal.takeOver ? t("goalsPaused") : goal.state === "active" ? <><p className="tabular-nums">{when(goal)}</p>{goal.watches?.length ? <GoalWatches watches={goal.watches} /> : null}</>
    : owner && (capped || goal.state === "waiting") ? mayAnswer && !capped ? t("goalsTickAnswer") : t("goalsTickOwner", { name: owner })
    : t(capped ? "goalsTickCap" : goal.state === "waiting" ? "goalsTickWaiting" : "goalsTickPaused") : null;
  const [reached, ...terms] = (goal?.doneWhen ?? t(goal?.state === "done" ? "goalsDone" : "goalsFinish")).split(/\n+/);
  /** An admin sets the cap of a teammate's goal too, but not of one they may take over. */
  const setsCap = !ended && (!owner || (reader && web && isOrgAdminRole(role)));
  const side = goal ? (
    <>
      <GoalRoute steps={plan} ended={ended} over={goal.state === "done"} tick={tick} end={reached} endNote={terms.join("\n")} unfolded={unfolded} onUnfold={() => setUnfolded(true)} />
      {goal.credits ? <div className="mt-6 border-t border-divider-subtle pt-6 dark:border-border"><GoalCredits credits={goal.credits} onEdit={setsCap ? () => setDialog("cap") : undefined} /></div> : null}
      {goal.access === "team" && (goal.takeOver || !web) ? null : owner ? <GoalReaders goal={goal} /> : web ? <GoalAudience goal={goal} busy={busy} onChoose={see} onPeople={() => setDialog("people")} /> : null}
    </>
  ) : null;

  const scene = JSON.stringify([goal?.id, goal?.state, plan.map(({ done }) => done), talking, unfolded]);
  const waiting = !!goal && (goal.state === "waiting" || capped);

  return (
    <Glide scene={scene} className={cn("@container/pane relative", GOAL_NOW[waiting ? "waiting" : goal?.state ?? "active"])} {...chat?.drop}>
      <div ref={root} className={cn("flex flex-col", talking ? "h-[calc(100svh-var(--above,0px))]" : "min-h-[calc(100svh-var(--above,0px))]")}>
        {chat?.dropping}
        {page.inline && !talking ? null : <GoalHeader
          back={goal?.access === "team" && isOrgAdminRole(role) ? "/goals?tab=team" : undefined}
          title={goal ? goal.title : t("goalsNewTitle")}
          badge={goal ? <><GoalBadge state={goal.state} theirs={!!owner} capped={capped} className="@max-[900px]/pane:hidden" /><span role="status" className="sr-only">{t(capped ? "goalsCapped" : owner && goal.state === "waiting" ? "goalsWaitsFor" : STATUS[goal.state])}</span></> : null}
          scrolled={scrolled || pageScrolled}
          // While Waka starts the approved goal there is no talk left to drop.
          actions={!goal ? page.startOver && talking && !(starting && (working || turn.looking)) ? (
            <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-foreground" onClick={page.startOver}>{t("goalsStartOver")}</Button>
          ) : null : owner ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground @min-[900px]/pane:mr-3">
              <PersonAvatar id={owner} personId={goal.owner.userId ?? ""} label={owner} className="size-6 text-xs" />
              <span className="max-w-56 truncate @max-[900px]/pane:sr-only">{t("goalsOwner", { name: owner })}</span>
            </p>
          ) : ended ? null : (
            <GoalActions
              paused={goal.state === "paused"} busy={busy}
              onPause={() => void act({ action: "pause" })} onResume={capped || goal.takeOver ? undefined : () => void resume()} onStop={() => setDialog("stop")}
              onHandover={web && !goal.offer ? () => setDialog("handover") : undefined}
            />
          )}
        >
          {goal ? (
            <GoalFacts
              open={facts}
              onOpen={setFacts}
              step={ended && step >= 0 ? t("goalsStoppedAt", { step: step + 1 }) : plan[step]?.step ?? t("goalsAllDone")}
              when={capped ? t("goalsCapped") : when(goal)}
              waiting={waiting}
              track={<GoalTrack done={plan.map(({ done }) => done)} />}
            >
              {side}
            </GoalFacts>
          ) : null}
        </GoalHeader>}
        <div className="flex min-h-0 w-full flex-1">
          <div className="flex min-w-0 flex-1 flex-col">
            {!talking && chat ? (
              <div className={GOAL_COLUMN}>
                <GoalAsk chat={chat} />
              </div>
            ) : (
              <>
                <ChatMessages
                  {...chat}
                  surface="goal"
                  column={GOAL_COLUMN}
                  label={goal?.title ?? t("goalsNewTitle")}
                  messages={shown.map(({ message }) => message)}
                  prompts={shown.map(({ prompt }) => prompt)}
                  waiting={chat?.waiting && !behind}
                  before={above}
                  onScroll={({ target }) => setScrolled((target as HTMLElement).scrollTop > 4)}
                >
                  {hasFooter ? (
                    <GoalConversationFooter
                      goal={goal}
                      note={note}
                      owner={owner}
                      capped={capped}
                      busy={busy}
                      onRaise={(capCredits) => { moveFocus.current = true; return raise(capCredits); }}
                      onResume={() => void resume()}
                      onAccept={() => void accept()}
                      onEndOffer={() => void act({ action: "offer", memberId: null })}
                      capFieldClassName="w-28 @max-[640px]/pane:h-10"
                      actionClassName={ACT}
                      // A wide page has it at the top, where Pause was.
                      resumeClassName={cn("mt-3 @min-[900px]/pane:hidden", ACT)}
                    />
                  ) : null}
                </ChatMessages>
                <div className={cn(GOAL_COLUMN, "pb-6 @max-[640px]/pane:pb-4")}>
                  {chat ? chat.composer : goal?.slackUrl ? (
                    <a href={goal.slackUrl} target="_blank" rel="noreferrer" className={cn(buttonVariants({ variant: !owner && goal.state === "waiting" ? "default" : "outline" }), "@max-[640px]/pane:h-10 @max-[640px]/pane:w-full")}>
                      <ExternalLink aria-hidden strokeWidth={1.7} />
                      {t(!owner && goal.state === "waiting" ? "goalsAnswer" : "goalsOpenThread")}
                    </a>
                  ) : null}
                </div>
              </>
            )}
          </div>
          {goal ? <aside data-enter aria-label={t("goalsFacts")} className="goal-scroll w-[328px] shrink-0 overflow-y-auto border-l border-divider-subtle px-6 pt-6 pb-8 dark:border-border @max-[900px]/pane:hidden">{side}</aside> : null}
        </div>
      </div>
      {goal ? (
        <>
          <GoalStopDialog open={dialog === "stop"} title={goal.title} onClose={() => setDialog(null)} onStop={() => { setDialog(null); void act({ action: "stop" }); }} />
          <GoalPeopleDialog protectedHistory={goal.protectedHistory} open={dialog === "people" || dialog === "handover-people"} ended={ended} people={goal.people ?? []} busy={busy} onClose={() => setDialog(dialog === "handover-people" ? "handover" : null)} onSave={share} />
          <GoalHandoverDialog open={dialog === "handover"} people={goal.people ?? []} busy={busy} onClose={() => setDialog(null)} onAdd={() => setDialog("handover-people")} onOffer={offer} />
          <GoalPeopleRemoveDialog open={dialog === "alone" || dialog === "remove"} stays={dialog === "remove" && goal.visibility === "org"} people={goal.people ?? []} onClose={() => setDialog(null)} onRemove={() => {
            setDialog(null);
            // People first, so that whatever fails after it leaves nobody who can write.
            void act({ action: "people", memberIds: [] }, ...(dialog === "alone" && goal.visibility === "org" ? [{ action: "visibility", visibility: "personal" } as const] : []))
              // The button that opened this is gone. Whoever went on to write keeps the focus. The panel is there twice, and the hidden one takes none.
              .then(() => {
                if (document.activeElement?.matches("body, input[type=radio]")) root.current?.querySelectorAll<HTMLElement>("input[type=radio]:checked").forEach((radio) => radio.focus());
              });
          }} />
          <GoalShareDialog protectedHistory={goal.protectedHistory} open={dialog === "share"} ended={ended} onClose={() => setDialog(null)} onShare={() => { setDialog(null); void act({ action: "visibility", visibility: "org" }); }} />
          {goal.credits ? <GoalCapDialog open={dialog === "cap"} credits={goal.credits} busy={busy} onClose={() => setDialog(null)} onSave={raise} /> : null}
          {goal.credits ? <GoalCapDialog open={dialog === "accept"} credits={{ used: 0, cap: goal.credits.cap }} busy={busy} onClose={() => setDialog(null)} onSave={(capCredits) => change({ action: "accept", capCredits })} /> : null}
        </>
      ) : null}
    </Glide>
  );
}

const STATUS = { active: "goalsActive", waiting: "goalsWaiting", paused: "goalsPaused", done: "goalsDone", stopped: "goalsStopped" } as const;

/** Where a new goal begins: one question, one message box. */
function GoalAsk({ chat }: { chat: Pick<ChatParts, "draft" | "setDraft" | "send" | "failed" | "attached" | "blocked"> }) {
  const { t } = useLocale();
  const { draft, setDraft, send, failed, attached, blocked } = chat;
  const field = React.useRef<HTMLTextAreaElement>(null);
  const id = React.useId();
  return (
    <div className="w-full max-w-[688px] pt-20 pb-12 @max-[640px]/pane:pt-6 @max-[640px]/pane:pb-8">
      <h1 id={id} className="text-2.5xl leading-9 font-semibold tracking-[-0.01em]">{t("goalsAsk")}</h1>
      <form
        className="mt-5 rounded-2xl border border-input bg-card p-4 transition-colors duration-150 focus-within:border-subtle-foreground dark:bg-input/30"
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        <textarea
          ref={field}
          autoFocus
          aria-labelledby={id}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            send();
          }}
          placeholder={t("goalsAskPlaceholder")}
          className="field-sizing-content block max-h-[50svh] min-h-[78px] w-full resize-none bg-transparent px-1 text-md leading-[26px] outline-none placeholder:text-muted-foreground max-md:[font-size:1rem]"
        />
        <div className="-mx-2">{attached}</div>
        <div className="mt-3 flex items-center justify-between gap-3 pl-1 text-2sm text-muted-foreground">
          <span>{t("goalsAskFoot")}</span>
          <Button type="submit" disabled={!draft.trim() || blocked}>{t("goalsCreate")}</Button>
        </div>
      </form>
      {failed ? <p role="alert" className="mt-2 text-sm text-destructive">{t("chatSendError")}</p> : null}
      <ul className="mt-6 divide-y divide-divider-subtle dark:divide-border">
        {(["goalsExampleCalls", "goalsExampleInvoices", "goalsExampleHire"] as const).map((key) => (
          <li key={key}>
            <button
              type="button"
              onClick={() => {
                setDraft(t(key));
                field.current?.focus();
              }}
              className="w-full rounded-xs py-3 text-left text-sm leading-[22px] text-pretty text-muted-foreground transition-colors duration-150 hover:text-primary active:text-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {t(key)}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The way back to the list, the goal's name and what can be done with it. */
export function GoalHeader({ back = "/goals", title, badge, actions, scrolled, children }: {
  back?: string; title?: React.ReactNode; badge?: React.ReactNode; actions?: React.ReactNode; scrolled: boolean; children?: React.ReactNode;
}) {
  const { t } = useLocale();
  return (
    <header className="sticky top-0 z-6 bg-background">
      <div className="flex h-16 w-full items-center gap-3 px-8 @max-[900px]/pane:h-auto @max-[900px]/pane:min-h-14 @max-[900px]/pane:py-1 @max-[900px]/pane:px-6 @max-[640px]/pane:gap-2 @max-[640px]/pane:px-4">
        <Link href={back} className="-mr-1 flex shrink-0 items-center gap-2 rounded-xs text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring @max-[900px]/pane:hidden">
          {t("navGoals")}
          <ChevronRight aria-hidden className="size-3.5 text-subtle-foreground" strokeWidth={1.7} />
        </Link>
        <Link href={back} aria-label={t("goalsBack")} className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "-ml-2 text-muted-foreground @min-[900px]/pane:hidden")}>
          <ChevronLeft aria-hidden className="size-[18px]" strokeWidth={1.7} />
        </Link>
        <h1 className="line-clamp-2 min-w-0 text-sm font-semibold break-words @max-[900px]/pane:line-clamp-3 @max-[900px]/pane:text-md @max-[900px]/pane:leading-5">{title}</h1>
        {badge}
        {actions ? <div className="ml-auto flex shrink-0 gap-1 @min-[900px]/pane:-mr-3">{actions}</div> : null}
      </div>
      {children}
      <span aria-hidden className={cn("absolute inset-x-0 bottom-0 h-px bg-border transition-opacity duration-150", children ? "@max-[900px]/pane:hidden" : "@max-[900px]/pane:opacity-100", scrolled ? "opacity-100" : "opacity-0")} />
    </header>
  );
}

/** Pause or resume, hand over and stop. */
function GoalActions({ paused, busy, onPause, onResume, onHandover, onStop }: {
  paused: boolean; busy: boolean; onPause: () => void; onResume?: () => void; onHandover?: () => void; onStop: () => void;
}) {
  const { t } = useLocale();
  const actions = [
    // One key for both, so that the button keeps the focus as it turns into the other.
    ...(!paused ? [{ key: "pause", name: t("remindersActionPause"), Icon: Pause, size: "size-4", run: onPause }]
      : onResume ? [{ key: "pause", name: t("remindersActionResume"), Icon: Play, size: "size-4", run: onResume }] : []),
    ...(onHandover ? [{ key: "handover", name: t("goalsHandover"), Icon: UserRound, size: "size-4", run: onHandover }] : []),
    { key: "stop", name: t("goalsStopConfirm"), Icon: Square, size: "size-3.5", run: onStop },
  ];
  return (
    <>
      {actions.map(({ key, name, Icon, size, run }) => (
        <Button key={key} variant="ghost" size="sm" disabled={busy} focusableWhenDisabled onClick={run} className="text-muted-foreground hover:text-foreground @max-[900px]/pane:hidden">
          <Icon fill="currentColor" strokeWidth={0} className={size} />{name}
        </Button>
      ))}
      <div className="@min-[900px]/pane:hidden">
        <DropdownMenu>
          <DropdownMenuTrigger aria-label={t("goalsMore")} className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "-mr-2 text-muted-foreground")}><Ellipsis aria-hidden strokeWidth={2} /></DropdownMenuTrigger>
          <DropdownMenuContent>
            {actions.map(({ key, name, Icon, size, run }) => <DropdownMenuItem key={key} disabled={busy} onClick={run}><Icon fill="currentColor" strokeWidth={0} className={size} />{name}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </>
  );
}

/** On a narrow page the plan and credits fold into one line, which opens over the conversation. */
function GoalFacts({ open, onOpen, step, when, waiting, track, children }: {
  open: boolean; onOpen: (open: boolean) => void; step: string; when: string; waiting: boolean; track: React.ReactNode; children: React.ReactNode;
}) {
  const box = React.useRef<HTMLDivElement>(null);
  const button = React.useRef<HTMLButtonElement>(null);
  const close = React.useEffectEvent(() => onOpen(false));
  React.useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      // A dialog opened from here stands on its own.
      if (event.target instanceof Node && document.body.contains(event.target) && !box.current?.contains(event.target) && !(event.target as Element).closest?.("[role=dialog], [role=alertdialog], [data-slot$=overlay]")) close();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.querySelector("[role=dialog], [role=alertdialog]")) return;
      close();
      button.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  const id = React.useId();
  return (
    <div ref={box} className="relative @min-[900px]/pane:hidden">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => onOpen(!open)}
        className="flex h-11 w-full items-center gap-3 px-6 pb-1 text-left text-2sm text-muted-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring @max-[640px]/pane:px-4"
      >
        <b className="min-w-0 flex-1 truncate font-medium text-foreground">{step}</b>
        <span className={cn("shrink-0 tabular-nums", waiting && "font-medium text-warning")}>{when}</span>
        <ChevronDown aria-hidden className={cn("size-3.5 shrink-0 text-subtle-foreground transition-transform duration-200 motion-reduce:transition-none", open && "rotate-180")} />
      </button>
      <div className="absolute inset-x-0 -bottom-1 z-2">{track}</div>
      <div id={id} hidden={!open} className={cn("absolute inset-x-0 top-full max-h-[calc(100svh-180px)] overflow-y-auto border-b border-border bg-background px-6 pt-8 pb-6 shadow-overlay motion-safe:animate-in motion-safe:duration-180 motion-safe:fade-in-0 motion-safe:slide-in-from-top-3 @max-[640px]/pane:px-4 @max-[640px]/pane:pt-6", !open && "hidden")}>
        <div className="max-w-[420px]">{children}</div>
      </div>
    </div>
  );
}
