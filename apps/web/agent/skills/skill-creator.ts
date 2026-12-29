import { BUILTIN_SKILLS } from "@waka/db";
import { defineDynamic, defineSkill } from "eve/skills";

const skillCreator = defineSkill({
  description: BUILTIN_SKILLS[0].description,
  content: [
    "For an explicit teaching request with an attached screen recording, use learn_recording if available. Share only its private draft link and any transcription warning. Never quote the lesson or transcript in a channel or publish it as part of learning.",
    "Change team skills only when the user asks. The shared source for a team skill is /team/skills/<name>/SKILL.md and its supporting files. The directory Eve gives you when loading a skill is a session copy for running the skill.",
    "Keep how the team does a kind of work in the skill for that work, and nowhere in memory. For skills written in this chat, show an admin the content and write it after a yes. For anyone else, submit a draft and say that nothing changes until an admin publishes it. An `organization` memory entry that says otherwise keeps applying until the skill is written or published; before then, do not offer or mention deleting it, even alongside saving. Once the skill is written or published, point the entry out and ask whether to delete it, if you have the tool to remove it.",
    "Only admins can create, change or remove team skills. If a write under /team/skills is refused and the refusal says how to submit a draft, do that. Otherwise tell the user to ask an admin, or offer to save the draft under /member/workspace/drafts/<name>/.",
    "Leave out customer names, email addresses, phone numbers and other personal data that only come from the example you worked on, and write a role or a placeholder instead. Keep the addresses and numbers the user wants the skill to use.",
    "Use 1–64 lowercase letters, digits and single hyphens for the folder name. Start SKILL.md with YAML frontmatter containing the same name and a description of what the skill does and when to use it.",
    "Keep the procedure in SKILL.md. Use relative paths for supporting material in scripts/, references/ and assets/. Run scripts by their path from the skill folder.",
    "For research, audit, shortlist or report skills, build the data files (.xlsx or .csv) on disk and publish a structured Waka Doc by default, regardless of item count. Pass the paths in the attachments of publish_doc() and link to the Doc in chat. Do not also call send_file() in chat by default. Use send_file() only for “no doc”, “file only”, an explicit request for the file in chat, or if publish_doc() fails, is unavailable, or returns requesterCannotOpenTeamDoc: true. For “no doc” or “file only”, skip the Doc and send the files in chat unless excluded. “No file” skips building and attaching files but keeps the Doc unless excluded. “Chat only” skips both.",
    "Draft new skills in the session workspace and test scripts on sample input. Publish skills written in this chat by creating /team/skills/<name>/ and writing SKILL.md and its supporting files there. If creating would replace an existing name, explain which team files will be replaced and ask for confirmation before writing. The names skill-creator and aisa are reserved.",
    "In calculations, test cutoffs on unrounded values and round shown figures to the nearest. If a rounded figure would then look equal to its cutoff, show more decimals.",
    "For a connector step, instruct Waka to use the integration_* tools and declare the providers as a space-separated string in metadata.waka-connectors. Sandbox scripts cannot call those tools.",
    "To customize a managed skill, copy it to a team skill with a new name before editing the copy.",
    "For an outside ZIP, folder or public repository, unpack in the session workspace and inspect the files; ask which skill to install if the source holds several. For an admin, call workspace_settings with install_team_skill and the chosen folder's path; its card previews and confirms installation. Never install an outside skill by writing under /team/skills. For a non-admin, use submit_team_skill instead.",
    "For small changes, edit the source under /team/skills/<name>/ and retest. Remove that source folder only when the user asks. The updated skill is available to the agent on the next turn. To share a skill, ZIP the source folder in the session workspace and send it with send_file.",
    "To turn a team skill on or off, use workspace_settings with toggle_team_skill.",
  ].join("\n"),
});

// Register the fixed definition at runtime to avoid Eve baking its SKILL.md into a snapshot.
export default defineDynamic(() => skillCreator);
