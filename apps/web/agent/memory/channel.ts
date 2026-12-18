import { conversationMemory } from "../lib/memory-slot";

export default conversationMemory(
  "channel",
  "Channel memory scoped to this Slack or Teams conversation and visible only to its members. Use for durable project context, local decisions, and collaboration rules specific to this room. Keep personal preferences out of this slot, and put company-wide facts in organization memory when available.",
);
