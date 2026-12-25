import { db } from "@waka/db";

import type { Locale } from "../../lib/locale";
import { goalCardLocale } from "./goals";
import { verifyRoom } from "./teams-directory";
import { teamsProfileMatchesUser, teamsUserColumns } from "./teams-member";
import { readTeamsDestination, teamsDestination } from "./teams-scheduled";

const copy: Record<Locale, Record<"offered" | "left", (from: string, to: string) => string>> = {
  en: {
    offered: (from, to) => `${from} handed this goal over to ${to}.`,
    left: (from, to) => `${to} took this goal over after ${from} left the team.`,
  },
  zh: {
    offered: (from, to) => `${from} 已将这个目标转交给 ${to}。`,
    left: (from, to) => `${from} 离开团队后，${to} 接手了这个目标。`,
  },
  "pt-BR": {
    offered: (from, to) => `${from} transferiu esta meta para ${to}.`,
    left: (from, to) => `${to} assumiu esta meta depois que ${from} saiu da equipe.`,
  },
  de: {
    offered: (from, to) => `${from} hat dieses Ziel an ${to} übergeben.`,
    left: (from, to) => `${to} hat dieses Ziel übernommen, nachdem ${from} das Team verlassen hat.`,
  },
};

/** The line that the logs of both goals get. `how`: the owner offered the goal, or left the team. */
export async function handoverEntry(userId: string, how: "offered" | "left", from: string, ...text: string[]) {
  const [locale, user] = await Promise.all([goalCardLocale(userId, ...text), db.query.user.findFirst({ where: { id: userId }, columns: { name: true } })]);
  return copy[locale][how](from, user!.name);
}

/**
 * The Teams room that still gets the result after a handover: the new owner has to be in it now. The address names them, so
 * every later message is checked against them. A private chat stays with the old owner.
 */
export async function handoverRoom(organizationId: string, { from, to }: { from: string; to: string }, postTo?: string) {
  const place = postTo ? readTeamsDestination(postTo) : null;
  if (place?.chatType !== "group") return;
  const [room, user] = await Promise.all([
    verifyRoom(organizationId, from, place.fields).catch(() => undefined),
    db.query.user.findFirst({ where: { id: to }, ...teamsUserColumns }),
  ]);
  const person = user && room?.roster.find(profile => teamsProfileMatchesUser(profile, user));
  return person && teamsDestination({ ...place.fields, teamsUserId: person.id, teamsAadObjectId: person.aadObjectId }, true)?.channelId;
}
