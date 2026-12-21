import { notFound } from "next/navigation";
import { reviewTeamRequest } from "@waka/db";
import { RequestReview } from "@/components/team-requests";
import { requestActor } from "../member";

export default async function ReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requestActor();
  if (!actor) notFound();
  const { id } = await params;
  const review = await reviewTeamRequest(actor, id);
  if (!review) notFound();
  return <RequestReview key={id} orgId={actor.organizationId} review={review} />;
}
