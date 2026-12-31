import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { firstUpdateComing } from "@/agent/lib/first-update";
import { connectServiceLook, listSignInServices } from "@/lib/api/catalog-connection";
import { connectsDirectly, directStartPath, isDirectNavigation, readChatConnect, readHandoffLink, readToolsLink } from "@/lib/api/chat-connect";
import { START_PATH } from "@/lib/auth/post-auth-destination";
import { resolveRequestUserId } from "@/lib/auth/session-user";
import { openHandoffLink } from "@/lib/connect-link";
import { ACCOUNT_NAME_MAX } from "@waka/protocol/connector-account-name";
import { PLAID_SERVICE } from "@/lib/plaid/service";
import { isStartUpdate } from "@/lib/start-updates";

import { ConnectRequestView, HandoffView } from "../connect-view";
import { RoleView, StoppedView } from "../invitee-page";
import { ToolsView } from "../tools-view";

export const dynamic = "force-dynamic";

/**
 * A chat sign-in link. Read-only for anyone but the person it is for: link previews fetch it, so only the form's POST
 * starts anything. With nothing to choose, that person, signed in, goes straight on to the sign-in (checked on the
 * server, so a link scanner that runs scripts still only sees this page). A tools link asks where the person works and then
 * shows the services to pick from. A handoff link names the member it signs in and what they connect.
 */
export default async function ConnectPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ stay?: string; taken?: string | string[]; scope?: string | string[]; name?: string | string[]; failed?: string | string[]; update?: string | string[]; service?: string | string[] }>;
}) {
  const { token } = await params;
  const { stay, taken, scope, name, failed, update, service } = await searchParams;
  if (openHandoffLink(token, 0)) {
    const handoff = await readHandoffLink(token);
    const look = typeof service === "string" ? await connectServiceLook(service) : null;
    // Whoever used it is signed in by now, and anyone else can sign in there.
    if (!handoff || !look || typeof update !== "string" || !isStartUpdate(update)) redirect(START_PATH);
    return <HandoffView token={token} memberName={handoff.member.name} update={update} service={{ id: String(service), ...look }} />;
  }
  const tools = await readToolsLink(token);
  if (tools) {
    const { link, orgName, slackUrl, stopped, actor, department } = tools;
    const invitee = { token, personName: link.name, orgName };
    if (stopped) return <StoppedView {...invitee} slackUrl={slackUrl} />;
    if (!department) return <RoleView {...invitee} failed={failed !== undefined} />;
    const [services, updateComing] = await Promise.all([listSignInServices(link.orgId, actor), actor ? firstUpdateComing(actor) : false]);
    return (
      <ToolsView
        {...invitee}
        department={department}
        updateComing={updateComing}
        services={services}
        failed={services?.find((item) => item.service === failed)?.name ?? null}
        slackUrl={slackUrl}
      />
    );
  }
  const requestHeaders = await headers();
  const sessionUserId = await resolveRequestUserId(new Request("http://connect.local", { headers: requestHeaders }));
  const read = await readChatConnect(token, sessionUserId, scope === "team" ? "team" : undefined);
  if (!read.ok) return <ConnectRequestView request={null} />;
  // A page render is a GET; a prefetch or prerender of it says so in its headers.
  if (!stay && isDirectNavigation(requestHeaders, "GET") && connectsDirectly(read, sessionUserId)) redirect(directStartPath(token));
  const { link, summary, adminRequired, notForAdmin, signInRequired, signedInAsOther } = read;
  return (
    <ConnectRequestView
      request={{
        token,
        kind: link.kind ?? "connector",
        scope: link.scope,
        chooseScope: Boolean(link.chooseScope),
        inRoom: Boolean(link.roomSession),
        bank: link.service === PLAID_SERVICE,
        memberName: summary.memberName,
        orgName: summary.orgName,
        service: link.service,
        serviceName: summary.serviceName,
        iconUrl: summary.iconUrl,
        account: summary.account?.label ?? null,
        missingAccess: link.missingAccess,
        usable: summary.usable,
        takenNames: summary.takenNames,
        givenName: typeof name === "string" ? name.slice(0, ACCOUNT_NAME_MAX) : null,
        takenName: typeof taken === "string" ? taken.slice(0, ACCOUNT_NAME_MAX) : null,
        mode: summary.mode,
        credentials: summary.credentials,
        teamNeedsSignIn: !summary.chatOnly && sessionUserId !== link.userId,
        adminApproval: summary.adminApproval,
        adminRequired,
        notForAdmin,
        signInRequired,
        signedInAsOther,
      }}
    />
  );
}
