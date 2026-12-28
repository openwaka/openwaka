import { db } from "@waka/db";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { listSignInServices } from "@/lib/api/catalog-connection";
import { currentMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { getAuth } from "@/lib/auth/auth";
import { CONSOLE_HOME, loginHref, START_PATH } from "@/lib/auth/post-auth-destination";
import { handoffLinkUrl } from "@/lib/connect-link";
import { isPhoneOnboardingEnabled } from "@/lib/feature-flags";
import { ownBrowser } from "@/lib/in-app-browser";
import { slackResultNotice } from "@/lib/slack-connection-view";
import { INVITE_HREF, START_UPDATES, type StartUpdateId } from "@/lib/start-updates";

import { PickView } from "./pick-view";

/** Whether the team has Waka in Slack. */
export const hasSlack = async (organizationId: string) =>
  Boolean(await db.query.slackConnection.findFirst({ where: { organizationId }, columns: { id: true } }));

/** Whether the member can go on to invite their colleagues there. */
export const canInvite = async ({ organizationId, role }: { organizationId: string; role: string }) =>
  isOrgAdminRole(role) && await hasSlack(organizationId);

/** The member on a start page. Someone signed out signs in first and comes back to `path`. A team without these pages starts in chat. */
export async function startMember(path: string) {
  const member = await currentMember(new Request("http://start.local", { headers: await headers() }));
  if (!member) redirect(loginHref(path));
  if (!await isPhoneOnboardingEnabled(member.organizationId)) redirect(CONSOLE_HOME);
  return member;
}

/** `failed` is the service that did not connect for `update`, and `slack` is what came of adding Waka there. */
export async function PickPage({ update, failed, slack }: { update?: StartUpdateId; failed?: string; slack?: string }) {
  const requestHeaders = await headers();
  const member = await startMember(START_PATH);
  const services = await listSignInServices(member.organizationId, member);
  const updates = START_UPDATES.flatMap(({ id, services: ids }) => {
    const offered = services?.filter(({ service }) => ids.includes(service)) ?? [];
    return ids.length && !offered.length ? [] : [{ id, services: offered }];
  });
  const missing = services?.find(({ service }) => service === failed);
  const notice = slackResultNotice(slack);
  const userAgent = requestHeaders.get("user-agent") ?? "";
  const session = ownBrowser(userAgent) ? await (await getAuth()).api.getSession({ headers: requestHeaders }) : null;
  const url = session && handoffLinkUrl(session.session.id);
  return (
    <PickView
      updates={updates}
      inSlack={await hasSlack(member.organizationId)}
      incomplete={!services}
      failed={update && missing ? { update, service: missing } : null}
      notice={notice && !notice.ok ? notice.key : null}
      handoff={url ? { url, userAgent } : null}
      skipHref={await canInvite(member) ? INVITE_HREF : CONSOLE_HOME}
    />
  );
}
