import { GoalDetailView } from "@/components/goal-detail-view";

export default async function GoalPage({ params }: { params: Promise<{ goalId: string }> }) {
  return <GoalDetailView goalId={(await params).goalId} />;
}
