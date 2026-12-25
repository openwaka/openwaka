import { conversationMemory } from "../lib/memory-slot";

export default conversationMemory(
  "organization",
  "Organization-wide memory readable across all internal team chats. Use for verified company context, product facts, domain glossary, ownership, and short team-wide facts meant for everyone. How the team does a kind of work is a team skill. Only write facts the current member explicitly confirms for org-wide sharing; never promote personal preferences, private notes, or channel-only decisions without the sender's explicit confirmation.",
  { topics: true },
);
