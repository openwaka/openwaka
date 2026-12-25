import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { listSignInServices } from "@/lib/api/catalog-connection";
import { connectsDirectly, directStartPath, isDirectNavigation, readChatConnect, readToolsLink } from "@/lib/api/chat-connect";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { resolveRequestUserId } from "@/lib/auth/session-user";
import { ACCOUNT_NAME_MAX } from "@/lib/connector-account-name";

import { ConnectRequestView } from "../connect-view";
import { ToolsView } from "../tools-view";

export const dynamic = "force-dynamic";

/**
 * A chat sign-in link. Read-only for anyone but the person it is for: link previews fetch it, so only the form's POST
 * starts anything. With nothing to choose, that person, signed in, goes straight on to the sign-in (checked on the
 * server, so a link scanner that runs scripts still only sees this page). A tools link shows the services to pick from.
 */
export default async function ConnectPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ stay?: string; taken?: string | string[]; scope?: string | string[]; name?: string | string[]; failed?: string | string[] }>;
}) {
  const { token } = await params;
  const { stay, taken, scope, name, failed } = await searchParams;
  const tools = await readToolsLink(token);
  if (tools) {
    const services = await listSignInServices(tools.link.orgId, tools.actor);
    return (
      <ToolsView
        token={token}
        personName={tools.link.name}
        orgName={tools.orgName}
        services={services}
        failed={services?.find((item) => item.service === failed)?.name ?? null}
        slackUrl={tools.slackUrl}
      />
    );
  }
  const requestHeaders = await headers();
  const sessionUserId = await resolveRequestUserId(new Request("http://connect.local", { headers: requestHeaders }));
  const read = await readChatConnect(token, sessionUserId);
  if (!read.ok) return <ConnectRequestView request={null} />;
  // A page render is a GET; a prefetch or prerender of it says so in its headers.
  if (!stay && isDirectNavigation(requestHeaders, "GET") && connectsDirectly(read, sessionUserId)) redirect(directStartPath(token));
  const { link, summary, adminRequired, signInRequired, signedInAsOther } = read;
  return (
    <ConnectRequestView
      request={{
        token,
        kind: link.kind ?? "connector",
        scope: link.scope,
        chooseScope: Boolean(link.chooseScope) && isOrgAdminRole(summary.actor.role),
        pickedScope: scope === "team" ? "team" : link.scope,
        memberName: summary.memberName,
        orgName: summary.orgName,
        serviceName: summary.serviceName,
        iconUrl: summary.iconUrl,
        account: summary.account?.label ?? null,
        usable: summary.usable,
        takenNames: summary.takenNames,
        givenName: typeof name === "string" ? name.slice(0, ACCOUNT_NAME_MAX) : null,
        takenName: typeof taken === "string" ? taken.slice(0, ACCOUNT_NAME_MAX) : null,
        mode: summary.mode,
        adminApproval: summary.adminApproval,
        adminRequired,
        signInRequired,
        signedInAsOther,
      }}
    />
  );
}
