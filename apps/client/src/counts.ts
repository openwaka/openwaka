import { batch, computed, effect, signal, untracked } from "nsh";

import { get, me, teamPath, whileOpen } from "./session";
import { wide } from "./ui";

const REFRESH_MS = 60_000;

/** What `GET /api/orgs/{orgId}/activity` and `/goals` say about how much waits for the member. */
type Waiting = { waiting: { unread: boolean }[]; openRequests?: number };
type Goals = { goals: { mine: boolean; state: string }[] };

/** How much waits for the member on the pages that say so in the sidebar. Only a wide window has one, so a narrow one asks nothing. A failed read keeps what was known. */
export function createCounts() {
  const activity = signal(0);
  const goals = signal(0);

  async function load() {
    if (!wide()) return;
    const [waiting, list] = await Promise.all([
      me()?.activity ? teamPath("activity").then((path) => get<Waiting>(path)).catch(() => null) : null,
      me()?.goals ? teamPath("goals").then((path) => get<Goals>(path)).catch(() => null) : null,
    ]);
    batch(() => {
      if (waiting) activity.set(waiting.waiting.filter(({ unread }) => unread).length + (waiting.openRequests ?? 0));
      if (list) goals.set(list.goals.filter(({ mine, state }) => mine && state === "waiting").length);
    });
  }
  whileOpen(REFRESH_MS, () => void load());
  // The first read may come before the server has said what the team has, and a window may become wide later.
  const shown = computed(() => wide() && Boolean(me()?.activity || me()?.goals));
  effect(() => { if (shown()) untracked(() => void load()); });

  return { load, at: () => ({ activity: activity(), goals: goals() }) };
}
