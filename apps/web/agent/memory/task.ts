import { conversationMemory } from "../lib/memory-slot";
import { taskRunRecall } from "../lib/task-runs";

export default conversationMemory(
  "task",
  "Rules for future runs of this task. Describe how to interpret a source in words alone. Add new conventions separately. Do not replace or remove an earlier conversion rule when a source switches units. Never include readings, worked examples or run logs.",
  { extraRecall: taskRunRecall },
);
