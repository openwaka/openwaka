import { conversationMemory } from "../lib/memory-slot";

export default conversationMemory(
  "organization",
  "Organization-wide memory readable across all internal team chats. Use for verified company context, product facts, domain glossary, ownership, and team-wide conventions meant for everyone. Only write facts the current member explicitly confirms for org-wide sharing; never promote personal preferences, private notes, or channel-only decisions without the sender's explicit confirmation. Pin only facts most conversations need; file processes, per-tool or per-integration notes and customer details under a short topic (e.g., github, release-process, customer-acme) that is listed by name and read on demand.",
  { topics: true },
);
