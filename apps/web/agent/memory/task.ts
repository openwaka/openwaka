import { conversationMemory } from "../lib/memory-slot";
import { taskRunRecall } from "../lib/task-runs";

export default conversationMemory(
  "task",
  "Task memory carried across future isolated runs of this scheduled task only. Use for durable findings, verified source changes, recurring constraints, and lessons that improve later runs (e.g., vendor changed release day to Wednesday). Do not store single-run execution logs, delivery statuses, or raw payloads—recent run outcomes are supplied separately.",
  { extraRecall: taskRunRecall },
);
