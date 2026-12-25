import { MORNING_UPDATES, type MorningUpdate } from "@waka/protocol/morning-updates";

/**
 * What someone who comes from an ad can have every morning. A shop needs an app of its own before its sales can be read, and
 * ad spend and sign-ups join once Waka has read real accounts of both.
 */
const OFFERED = ["visitors", "shipped", "prices", "emails", "meetings"] as const;
export type StartUpdateId = (typeof OFFERED)[number];
export const START_UPDATES = MORNING_UPDATES.filter((update): update is MorningUpdate & { id: StartUpdateId } => (OFFERED as readonly string[]).includes(update.id));

export const isStartUpdate = (value: string): value is StartUpdateId => START_UPDATES.some(({ id }) => id === value);

/** The page of one update: its first report, once what it needs is connected. */
export const updateHref = (id: StartUpdateId) => `/start/${id}`;

/** Where an admin invites their colleagues in Slack. */
export const INVITE_HREF = "/start/invite";

/** Google signs nobody in inside an app such as Instagram. */
export const signsInWithGoogle = (service: string) => service === "gmail" || service.startsWith("google");
