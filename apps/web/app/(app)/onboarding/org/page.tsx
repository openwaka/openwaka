import { configuredChatApps, slackConfigured } from "@/lib/chat-apps";
import { CreateTeamForm } from "./create-team-form";

export const dynamic = "force-dynamic";

/** Team creation: the form lists the chat apps this deployment sets up, Slack first. */
export default function CreateOrganizationPage() {
  return <CreateTeamForm apps={[...(slackConfigured() ? ["slack" as const] : []), ...configuredChatApps()]} />;
}
