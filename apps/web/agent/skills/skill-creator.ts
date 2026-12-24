import { BUILTIN_SKILLS } from "@waka/db";
import { defineDynamic, defineSkill } from "eve/skills";

const skillCreator = defineSkill({
  description: BUILTIN_SKILLS[0].description,
  content: [
    "Change team skills only when the user asks. The shared source for a team skill is /team/skills/<name>/SKILL.md and its supporting files. The directory Eve gives you when loading a skill is a session copy for running the skill.",
    "Only admins can create, change or remove team skills. For anyone else, or when a write under /team/skills is refused, finish the draft in drafts/<name>/ of the active workspace and call workspace_settings submit_team_skill, which asks them to confirm and sends it to the admins. An admin publishes it or returns it with a reason. After a return, change the draft and submit it again. If submitting is refused, tell the user to ask an admin, or offer to save the draft under /member/workspace/drafts/<name>/.",
    "Leave customer names, email addresses, phone numbers and other personal data out of a skill the whole team will use. Write a role or a placeholder instead.",
    "Use 1–64 lowercase letters, digits and single hyphens for the folder name. Start SKILL.md with YAML frontmatter containing the same name and a description of what the skill does and when to use it.",
    "Keep the procedure in SKILL.md. Use relative paths for supporting material in scripts/, references/ and assets/. Run scripts by their path from the skill folder.",
    "For research, audit, shortlist or report skills, build the data files (.xlsx or .csv) on disk and publish a structured Waka Doc by default, regardless of item count. Pass the paths in the attachments of publish_doc() and link to the Doc in chat. Do not also call send_file() in chat by default. Use send_file() only for “no doc”, “file only”, an explicit request for the file in chat, or if publish_doc() fails, is unavailable, or returns requesterCannotOpenTeamDoc: true. For “no doc” or “file only”, skip the Doc and send the files in chat unless excluded. “No file” skips building and attaching files but keeps the Doc unless excluded. “Chat only” skips both.",
    "Draft new skills in the session workspace and test scripts on sample input. Publish by creating /team/skills/<name>/ and writing SKILL.md and its supporting files there. If installing or creating would replace an existing name, explain which team files will be replaced and ask for confirmation before writing. The names skill-creator and aisa are reserved.",
    "For a connector step, instruct Waka to use the relevant connector_* tools and declare the providers as a space-separated string in metadata.waka-connectors. Sandbox scripts cannot call those tools.",
    "To customize a managed skill, copy it to a team skill with a new name before editing the copy.",
    "For a ZIP or public repository, inspect the files before choosing a skill, and ask which one to install if the source holds several. Install only the chosen skill and its supporting files.",
    "For small changes, edit the source under /team/skills/<name>/ and retest. Remove that source folder only when the user asks. The updated skill is available to the agent on the next turn. To share a skill, ZIP the source folder in the session workspace and send it with send_file.",
    "To turn a team skill on or off, use workspace_settings with toggle_team_skill.",
  ].join("\n"),
});

// Register the fixed definition at runtime to avoid Eve baking its SKILL.md into a snapshot.
export default defineDynamic(() => skillCreator);
