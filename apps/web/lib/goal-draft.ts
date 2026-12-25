const read = (key: string) => {
  try { return window.localStorage.getItem(key); } catch { return null; }
};
const write = (key: string, value: string | null) => {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch { /* Without storage a talk about a new goal lasts as long as its page. */ }
};

const draftKey = (orgId: string) => `waka:new-goal:${orgId}`;

/** A new conversation about a goal. The server takes only IDs of this shape (parseWebThreadId) and adds the member itself. */
export function newGoalConversation(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return "goal-" + btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_");
}

export const isGoalConversation = (value: string | null) => /^goal-[\w-]{24,64}$/.test(value ?? "");

/** The conversation about a goal that has not started, so leaving and coming back goes on with it. */
export function goalDraft(orgId: string): string {
  return read(draftKey(orgId)) ?? startOver(orgId);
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
