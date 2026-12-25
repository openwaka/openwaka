import { db } from "@waka/db";

import type { Locale } from "../../lib/locale";
import { goalCardLocale } from "./goals";
import { verifyRoom } from "./teams-directory";
import { teamsProfileMatchesUser, teamsUserColumns } from "./teams-member";
import { readTeamsDestination, teamsDestination } from "./teams-scheduled";

const copy: Record<Locale, (from: string, to: string) => string> = {
  en: (from, to) => `${from} handed this goal over to ${to}.`,
  zh: (from, to) => `${from} 已将这个目标转交给 ${to}。`,
  "pt-BR": (from, to) => `${from} transferiu esta meta para ${to}.`,
  de: (from, to) => `${from} hat dieses Ziel an ${to} übergeben.`,
};

/** The line that the logs of both goals get. */
export async function handoverEntry(userId: string, { from, to }: { from: string; to: string }, ...text: string[]) {
  return copy[await goalCardLocale(userId, ...text)](from, to);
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
