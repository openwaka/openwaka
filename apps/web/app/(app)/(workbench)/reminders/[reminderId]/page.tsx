"use client";

import { use } from "react";

import { PageLoadError } from "@/components/page-header";
import { ReminderDetailView } from "@/components/reminder-detail-view";
import { useDemo } from "@/lib/state";

export default function ReminderDetailPage({ params }: { params: Promise<{ reminderId: string }> }) {
  const { reminderId } = use(params);
  const { dataSource, syncError, reloadWorkbench } = useDemo();
  return (
    <div className="flex min-w-0 max-w-full flex-col gap-3">
      {/* The detail view waits for the workbench's first load. When that load fails, offer its retry here. */}
      {dataSource !== "live" && syncError ? (
        <PageLoadError error={syncError} onRetry={reloadWorkbench} />
      ) : (
        <ReminderDetailView reminderId={reminderId} />
      )}
    </div>
  );
}
