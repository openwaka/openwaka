import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { connectsDirectly, directStartPath, isDirectNavigation, readChatConnect } from "@/lib/api/chat-connect";
import { resolveRequestUserId } from "@/lib/auth/session-user";
import { ACCOUNT_NAME_MAX } from "@/lib/connector-account-name";
import { PLAID_SERVICE } from "@/lib/plaid/service";

import { ConnectRequestView } from "../connect-view";

export const dynamic = "force-dynamic";

/**
 * A chat sign-in link. Read-only for anyone but the person it is for: link previews fetch it, so only the form's POST
 * starts anything. With nothing to choose, that person, signed in, goes straight on to the sign-in (checked on the
 * server, so a link scanner that runs scripts still only sees this page).
 */
export default async function ConnectPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ stay?: string; taken?: string | string[]; scope?: string | string[]; name?: string | string[] }>;
}) {
  const { token } = await params;
  const { stay, taken, scope, name } = await searchParams;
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
