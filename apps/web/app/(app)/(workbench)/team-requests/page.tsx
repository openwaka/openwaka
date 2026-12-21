import { listTeamRequests } from "@waka/db";
import { TeamRequests } from "@/components/team-requests";
import { requestActor } from "./member";

export default async function RequestsPage() {
  const actor = await requestActor();
  if (!actor) return null;
  return <TeamRequests orgId={actor.organizationId} items={await listTeamRequests(actor)} />;
}
