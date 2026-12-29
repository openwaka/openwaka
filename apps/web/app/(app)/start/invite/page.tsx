import { redirect } from "next/navigation";

import { connectServiceLook } from "@/lib/api/catalog-connection";
import { CONSOLE_HOME } from "@/lib/auth/post-auth-destination";
import { INVITE_HREF } from "@/lib/start-updates";

import { canInvite, startMember } from "../pick-page";
import { InviteView } from "./invite-view";
import { WORK } from "./invite-work";

export const dynamic = "force-dynamic";

/** The step after the first update: an admin invites their colleagues in Slack. */
export default async function StartInvitePage() {
  const member = await startMember(INVITE_HREF);
  if (!await canInvite(member)) redirect(CONSOLE_HOME);
  const looks = await Promise.all(WORK.map(({ service }) => connectServiceLook(service)));
  return <InviteView orgId={member.organizationId} icons={looks.map((look) => look?.iconUrl ?? null)} home={CONSOLE_HOME} />;
}
