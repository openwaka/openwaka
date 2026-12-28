import { db, requireRow, resolveTimeZone } from "@waka/db";

import type { DynamicContext } from "eve/tools";

import { isLocale } from "../../lib/locale";
import type { SessionIdentity } from "./identity";

export function memberPreferences(ctx: DynamicContext, scope: SessionIdentity) {
  const attrs = ctx.session.auth.current?.attributes;
  // A team task has a recipient, even though it runs without personal credentials.
  const memberId = scope.memberId ?? attrs?.scheduledRecipientMemberId;
  return ctx.memo(["member-preferences", scope.orgId, memberId ?? null, ctx.turn?.id ?? null], async () => {
    const org = await db.query.organization
      .findFirst({
        where: { id: scope.orgId },
        columns: { replyLanguage: true, timeZone: true },
        with: {
          members: {
            where: { id: typeof memberId === "string" ? memberId : "" },
            columns: {},
            with: { user: { columns: { locale: true, timeZone: true } } },
          },
        },
      })
      .then(requireRow);
    const user = org.members[0]?.user;
    const locale = isLocale(user?.locale) ? user.locale : "en";
    const teamLanguage = isLocale(org.replyLanguage) ? org.replyLanguage : undefined;
    return { locale, teamLanguage, replyLanguage: teamLanguage ?? locale, timeZone: resolveTimeZone(user?.timeZone, org.timeZone) };
  });
}
