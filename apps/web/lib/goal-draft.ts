/** The browser's own storage, or null where it is turned off. */
function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const read = (key: string) => {
  try { return storage()?.getItem(key) ?? null; } catch { return null; }
};
const write = (key: string, value: string | null) => {
  try {
    if (value === null) storage()?.removeItem(key);
    else storage()?.setItem(key, value);
  } catch { /* Without storage a talk about a new goal lasts as long as its page. */ }
};

const draftKey = (orgId: string) => `waka:new-goal:${orgId}`;
const DRAFT = /^goal-[A-Za-z0-9_-]{24,}$/;

/** A new conversation about a goal. The server takes only IDs of this shape (parseWebThreadId) and adds the member itself. */
export function newGoalConversation(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return "goal-" + btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_");
}

/** The conversation about a goal that has not started, so leaving and coming back goes on with it. */
export function goalDraft(orgId: string): string {
  const saved = read(draftKey(orgId));
  return saved && DRAFT.test(saved) ? saved : startOver(orgId);
}

export function startOver(orgId: string): string {
  const next = newGoalConversation();
  keepDraft(orgId, next);
  return next;
}
export const keepDraft = (orgId: string, conversation: string) => write(draftKey(orgId), conversation);

/** The goal has started, so the next new goal is another talk. Another tab can already have begun one. */
export function endGoalDraft(orgId: string, conversation: string) {
  if (read(draftKey(orgId)) === conversation) write(draftKey(orgId), null);
}

const visitKey = (goalId: string) => `waka:goal-visit:${goalId}`;
export const lastVisit = (goalId: string) => read(visitKey(goalId));
export const saveVisit = (goalId: string, at = new Date()) => write(visitKey(goalId), at.toISOString());
