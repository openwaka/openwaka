/** One run on its task's page. The page shows it only to people who can already see the task. */
export const runPath = (taskId: string, runId: string) => `/reminders/${taskId}?tab=runs&run=${encodeURIComponent(runId)}`;
