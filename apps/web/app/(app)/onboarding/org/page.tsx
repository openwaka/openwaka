import { billingEnabled } from "@waka/db";
import { headers } from "next/headers";

import { previewStarterRewards } from "@/lib/api/starter-rewards";
import { resolveRequestUserId } from "@/lib/auth/session-user";
import { configuredChatApps, slackConfigured } from "@/lib/chat-apps";
import { CreateTeamForm } from "./create-team-form";

export const dynamic = "force-dynamic";

/** Team creation. With a Slack app the form shows the setup steps ahead, else it lists the chat apps this deployment sets up. */
export default async function CreateOrganizationPage() {
  const requestHeaders = await headers();
  const userId = await resolveRequestUserId(new Request("http://onboarding.local", { headers: requestHeaders }));
  const rewards = userId ? await previewStarterRewards(userId, requestHeaders) : null;
  return <CreateTeamForm slack={slackConfigured()} apps={configuredChatApps()} rewards={rewards} noCredits={Boolean(userId) && billingEnabled() && !rewards} />;
}
