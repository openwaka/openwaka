import { MORNING_UPDATES } from "@waka/protocol/morning-updates";

import type { TranslationKey } from "./i18n";

/**
 * What someone who comes from an ad can have every morning. The page lists tools, so the update that needs none comes last.
 * A shop needs an app of its own before its sales can be read, and ad spend and sign-ups join once Waka has read real
 * accounts of both.
 */
const OFFERED = ["visitors", "shipped", "emails", "meetings", "prices"] as const;
export type StartUpdateId = (typeof OFFERED)[number];
export const START_UPDATES = OFFERED.map((id) => ({ ...MORNING_UPDATES.find((update) => update.id === id)!, id }));

/** What an update is called once it is chosen: on its page and as an automation. */
export const UPDATE_TITLE: Record<StartUpdateId, TranslationKey> = {
  visitors: "connectToolsVisitors",
  shipped: "connectToolsShipped",
  emails: "connectToolsMail",
  meetings: "connectToolsMeetings",
  prices: "startPrices",
};

export const isStartUpdate = (value: string): value is StartUpdateId => START_UPDATES.some(({ id }) => id === value);

/** The page of one update: its first report, once what it needs is connected. */
export const updateHref = (id: StartUpdateId) => `/start/${id}`;

/** Where an admin invites their colleagues in Slack. */
export const INVITE_HREF = "/start/invite";

/** Google signs nobody in inside an app such as Instagram. */
export const signsInWithGoogle = (service: string) => service === "gmail" || service.startsWith("google");
