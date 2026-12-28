import { GoalView } from "@/components/goal-view";

export default async function GoalPage({ params }: { params: Promise<{ goalId: string }> }) {
  return <GoalView goalId={(await params).goalId} />;
}
