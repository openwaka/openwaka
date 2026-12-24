/** What a member's skill draft looks like to an admin, shared by the pages, the chat cards and the routes. */
export type PersonalData = { path: string; line: number; kind: "email" | "phone"; masked: string };

type SkillSubmissionStatus = "pending" | "published" | "returned" | "replaced";

export type SkillSubmissionSummary = {
  id: string;
  name: string;
  description: string;
  status: SkillSubmissionStatus;
  /** Null when the account no longer exists. */
  submittedBy: string | null;
  submittedAt: string;
  decidedBy: string | null;
  returnReason: string | null;
};

/** Only while the draft is pending: its files are deleted with the decision. */
export type SkillSubmissionContent = {
  /** The team's skill this draft was compared with. Publishing sends it back, so nobody replaces a skill they did not see. */
  revision: string;
  /** The body of `SKILL.md`, without its frontmatter. */
  instructions: string;
  /** `text` is null for a file that is not text or too long to show here. The ZIP always has it. */
  files: Array<{ path: string; size: number; text: string | null }>;
  scripts: string[];
  connectors: string[];
  personalData: PersonalData[];
  /** What changes in the team's current skill of this name. Null when the name is free. `lines` start with `- ` or `+ `. */
  changes: Array<{ path: string; change: "added" | "changed" | "removed"; lines: string[] }> | null;
};

export type SkillSubmissionDetail = SkillSubmissionSummary & { content: SkillSubmissionContent | null };
