import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { connectServiceLook } from "@/lib/api/catalog-connection";
import { currentMember } from "@/lib/api/org-context";
import { CONSOLE_HOME, loginHref } from "@/lib/auth/post-auth-destination";
import { INVITE_HREF } from "@/lib/start-updates";

import { canInvite } from "../pick-page";
import { InviteView } from "./invite-view";
import { WORK } from "./invite-work";

export const dynamic = "force-dynamic";

/** The step after the first update: an admin invites their colleagues in Slack. */
export default async function StartInvitePage() {
  const member = await currentMember(new Request("http://start.local", { headers: await headers() }));
  if (!member) redirect(loginHref(INVITE_HREF));
  if (!await canInvite(member)) redirect(CONSOLE_HOME);
  const looks = await Promise.all(WORK.map(({ service }) => connectServiceLook(service)));
  return <InviteView orgId={member.organizationId} icons={looks.map((look) => look?.iconUrl ?? null)} home={CONSOLE_HOME} />;
}
