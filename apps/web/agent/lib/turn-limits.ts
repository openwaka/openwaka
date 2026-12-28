import { defineState } from "eve/context";
import { activeTurn, runs, usage, type SessionView } from "eve/events";
import type { HookContext } from "eve/hooks";

/** What one turn may use before it pauses for a continuation prompt. 0 turns a rule off. */
export type TurnLimits = { usd: number; minutes: number };

/**
 * Where the current turn started: the session's model cost then, and when it started or a member last answered one
 * of its prompts. Set by the turn-limits hook; null before a turn has started in this session.
 */
export type TurnMark = {
  costUsd: number;
  activeSinceMs: number;
  /** Scheduled turns retain their original permissions even after a continuation. */
  unattended?: true;
  /** Progress for a scheduled turn waiting at its own limit, distinct from a hard session cap. */
  checkpoint?: { steps: number; progress: string };
  /** When an unattended turn reached its limit and began its final reply. */
  wrapUpSinceMs?: number;
};

/** Time an unattended turn has for its final reply once it reaches a limit. After it, the run is cancelled. */
export const WRAP_UP_MINUTES = 3;

export const turnMark = defineState<TurnMark | null>("waka.turnMark", () => null);

type TurnContext = { session: Pick<HookContext["session"], "auth">; view: SessionView };

/** Marks the turn that starts now. */
export function markTurn({ session, view }: TurnContext, activeSinceMs = Date.now(), costUsd = usage(view).total.costUsd ?? 0) {
  const unattended = typeof session.auth.current?.attributes.scheduledOccurrenceId === "string";
  turnMark.update(() => ({ costUsd, activeSinceMs, ...(unattended && { unattended }) }));
}

/**
 * Marks the running turn again if its mark was lost. Eve repeats an interrupted first step from the checkpoint before
 * the turn, but does not send `turn.started` again. That leaves the mark of an earlier turn, or none.
 */
export function restoreTurnMark({ session, view }: TurnContext) {
  const turn = activeTurn(view);
  const startedMs = Date.parse(turn?.startedAt ?? "");
  const mark = currentTurnMark();
  if (!turn || Number.isNaN(startedMs) || (mark && mark.activeSinceMs >= startedMs)) return;
  const spent = runs(view, { turnId: turn.turnId }).reduce((sum, run) => sum + (run.usage?.costUsd ?? 0), 0);
  markTurn({ session, view }, startedMs, Math.max(0, (usage(view).total.costUsd ?? 0) - spent));
}

/** The turn limits from WAKA_TURN_USD_LIMIT (off by default) and WAKA_TURN_MINUTES_LIMIT (default 25). */
export function readTurnLimits(env: Record<string, string | undefined> = process.env): TurnLimits {
  return { usd: nonNegative(env.WAKA_TURN_USD_LIMIT, 0), minutes: nonNegative(env.WAKA_TURN_MINUTES_LIMIT, 25) };
}

function nonNegative(value: string | undefined, fallback: number) {
  const number = Number(value);
  return value?.trim() && Number.isFinite(number) && number >= 0 ? number : fallback;
}

type Usage = { costUsd?: number };

/**
 * Whether the turn must pause for a continuation prompt. It asks once the turn has spent `usd` of model cost since it
 * started or since the last approved continuation, or once `minutes` have passed since it started or a member last
 * answered it. An approval starts a new window for both rules. Eve calls this before each model call, from the
 * session's state as of its last checkpoint, so a step that is replayed after a crash still sees when the turn began.
 */
export function turnLimitReached(
  limits: TurnLimits,
  mark: TurnMark | null,
  { total, window }: { total: Usage; window: Usage },
  nowMs: number,
): boolean {
  if (!mark) return false;
  const used = total.costUsd ?? 0;
  // Total cost when the last continuation was approved; 0 before the first.
  const approvedAt = used - (window.costUsd ?? 0);
  if (limits.usd > 0 && used - Math.max(mark.costUsd, approvedAt) >= limits.usd) return true;
  return limits.minutes > 0 && nowMs - mark.activeSinceMs >= limits.minutes * 60_000;
}

/**
 * Eve asks before the next model call. Scheduled runs that cannot ask get a separate window for
 * their final reply because a long tool call can end well past the original deadline.
 */
export function turnMustStop(limits: TurnLimits, mark: TurnMark | null, usage: { total: Usage; window: Usage }, nowMs: number): boolean {
  if (!mark?.unattended) return turnLimitReached(limits, mark, usage, nowMs);
  return !!mark.checkpoint || (mark.wrapUpSinceMs !== undefined && nowMs - mark.wrapUpSinceMs >= WRAP_UP_MINUTES * 60_000);
}

/** The current turn's mark, or null where Eve has no session state to read. */
export function currentTurnMark(): TurnMark | null {
  try {
    return turnMark.get();
  } catch {
    return null;
  }
}

/** Ask for a save in the last three minutes, or the last fifth of a short window. */
export function saveBeforeLimit(minutes: number, mark: TurnMark | null, now: number) {
  if (!mark?.unattended || mark.wrapUpSinceMs !== undefined || minutes <= 0) return false;
  const left = minutes * 60_000 - (now - mark.activeSinceMs);
  return left > 0 && left <= Math.min(3, minutes / 5) * 60_000;
}

/** The creator's actual decision, for settled cards and product events. */
export function scheduledDecision(text: unknown) {
  if (text === "continue") return "accepted";
  if (text === "stop") return "declined";
  return text === "expired" ? "expired" : "failed";
}

/** Eve's native deny cancels the turn. Stop and expiry resume only the restricted handoff. */
export function answerTurn(mark: TurnMark, text: unknown, now: number, costUsd: number): TurnMark {
  if (!mark.checkpoint) return { ...mark, activeSinceMs: now };
  return { unattended: true, activeSinceMs: now, costUsd, ...(text !== "continue" && { wrapUpSinceMs: now }) };
}
