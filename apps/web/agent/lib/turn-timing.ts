import { calls, interactions, runs, turn, type SessionView } from "eve/events";

type Span = readonly [start: number, end: number];

/** Where a settled turn's wall-clock time went. Each figure is the union of its own spans, so parallel work counts once. */
export interface TurnTiming {
  /** An approval, budget, question or sign-in prompt of the turn was open and waiting on a person. */
  readonly approval_wait_ms?: number;
  /** A tool, subagent or workflow call was running, excluding the time it waited on its own prompt. */
  readonly tool_ms?: number;
  /** A model request was in flight. */
  readonly model_ms?: number;
}

const time = (at: string | undefined) => (at === undefined ? undefined : Date.parse(at));

/** Clips a span to the turn; a span still open at settlement ends with the turn. */
function clip(start: number | undefined, end: number | undefined, [from, to]: Span): Span | undefined {
  if (start === undefined || Number.isNaN(start)) return undefined;
  const a = Math.max(start, from), b = Math.min(end === undefined || Number.isNaN(end) ? to : end, to);
  return b > a ? [a, b] : undefined;
}

function union(spans: readonly Span[]): Span[] {
  const sorted = [...spans].sort((x, y) => x[0] - y[0]);
  const merged: [number, number][] = [];
  for (const [a, b] of sorted) {
    const last = merged.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return merged;
}

/** Wraps a span for flatMap, which would otherwise spread its two ends. */
const some = (span: Span | undefined): Span[] => (span ? [span] : []);

const total = (spans: readonly Span[]) => spans.reduce((sum, [a, b]) => sum + b - a, 0);

/** Removes every part of `spans` covered by `holes`; both are already merged. */
function subtract(spans: readonly Span[], holes: readonly Span[]): Span[] {
  const out: Span[] = [];
  for (const [a, b] of spans) {
    let start = a;
    for (const [h0, h1] of holes) {
      if (h1 <= start || h0 >= b) continue;
      if (h0 > start) out.push([start, h0]);
      start = Math.max(start, h1);
      if (start >= b) break;
    }
    if (start < b) out.push([start, b]);
  }
  return out;
}

/**
 * Splits a settled turn into waiting on a person, running tools and waiting on the model, from the persisted
 * session view so the figures survive a turn that resumes on another instance. Returns nothing when the turn
 * has no recorded start and end.
 */
export function turnTiming(view: SessionView, turnId: string): TurnTiming {
  const observed = turn(view, turnId);
  const start = time(observed?.startedAt), end = time(observed?.endedAt);
  if (start === undefined || end === undefined || Number.isNaN(start) || Number.isNaN(end) || end < start) return {};
  const bounds: Span = [start, end];
  const span = (t: { startedAt?: string; endedAt?: string }) => clip(time(t.startedAt), time(t.endedAt), bounds);

  const prompts = interactions(view).filter(i => i.turnId === turnId);
  const waiting = union(prompts.flatMap(i => some(span(i))));
  // A call's span opens when the model requests it, so a call waiting on its own approval is not yet running.
  const ownWait = new Map<string, Span[]>();
  for (const i of prompts) {
    const own = i.call?.callId === undefined ? undefined : span(i);
    if (own) ownWait.set(i.call!.callId, [...ownWait.get(i.call!.callId) ?? [], own]);
  }
  const working = calls(view, { turnId }).filter(c => c.parentCallId === undefined).flatMap(c => {
    const s = span(c);
    return s ? subtract([s], union(ownWait.get(c.callId) ?? [])) : [];
  });
  const thinking = runs(view, { turnId }).flatMap(r => some(span(r)));
  return { approval_wait_ms: total(waiting), tool_ms: total(union(working)), model_ms: total(union(thinking)) };
}
