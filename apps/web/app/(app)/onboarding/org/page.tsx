import { billingEnabled, db } from "@waka/db";
import { headers } from "next/headers";
import { EarlyAccessNotice } from "@/components/early-access-notice";
import { applicationRequired } from "@/lib/early-access-config";
import { earlyAccessExpired, hasEarlyAccess, unusedEarlyAccessApproval } from "@/lib/auth/early-access";
import { captureProductEvent } from "@/lib/analytics/product-server";

import { previewStarterRewards } from "@/lib/api/starter-rewards";
import { resolveRequestUserId } from "@/lib/auth/session-user";
import { configuredChatApps, slackConfigured } from "@/lib/chat-apps";
import { CreateTeamForm } from "./create-team-form";

export const dynamic = "force-dynamic";

/** Team creation. With a Slack app the form shows the setup steps ahead, else it lists the chat apps this deployment sets up. */
export default async function CreateOrganizationPage() {
  const requestHeaders = await headers();
  const userId = await resolveRequestUserId(new Request("http://onboarding.local", { headers: requestHeaders }));
  if (userId && applicationRequired()) {
    const user = await db.query.user.findFirst({ where: { id: userId } });
    if (user && !await hasEarlyAccess(user)) {
      captureProductEvent("waka_early_access_blocked", { userId }, { entry_point: "onboarding" });
      const application = user.emailVerified ? await db.query.earlyAccessApplication.findFirst({ where: { email: user.email.toLowerCase() } }) : null;
      return <EarlyAccessNotice state={application?.status === "approved" && earlyAccessExpired(application) ? "expired" : application ? "pending" : "blocked"} />;
    }
  }
  const rewards = userId ? await previewStarterRewards(userId, requestHeaders) : null;
  const user = userId ? await db.query.user.findFirst({ where: { id: userId } }) : null;
  const approval = user ? await unusedEarlyAccessApproval(db, user) : null;
  return <CreateTeamForm slack={slackConfigured()} apps={configuredChatApps()} rewards={rewards} noCredits={Boolean(userId) && billingEnabled() && !rewards && !approval} />;
}
