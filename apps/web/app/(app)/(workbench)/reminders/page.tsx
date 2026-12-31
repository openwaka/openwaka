"use client";

import { AutomationsOverview } from "@/components/automations-overview";
import { ReminderView } from "@/components/reminder-view";
import { useWorkbenchOrg } from "@/components/workbench-state";

export default function RemindersPage() {
  const { unifiedGoals } = useWorkbenchOrg();
  if (unifiedGoals) return <AutomationsOverview />;
  return (
    <div className="flex min-w-0 max-w-full flex-col gap-3">
      <ReminderView />
    </div>
  );
}
