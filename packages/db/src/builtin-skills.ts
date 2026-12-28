/** The Eve agent and console share this list of reserved built-in skill names and descriptions. */
export const BUILTIN_SKILLS = [
  {
    name: "skill-creator",
    description:
      "Add, change, remove, install or export the team's skills. Use when the user asks to turn a workflow into a skill (\"turn this into a skill\"), to install a skill from a ZIP they sent or a GitHub link (\"install this skill\"), to change, remove or send a skill, to keep a way of working for the whole team (\"we all do it this way from now on\"), or asks how skills work.",
  },
  {
    name: "aisa",
    description:
      "Look up facts outside this chat and workspace or generate images and videos with the built-in AIsa tools (aisa_search, aisa_get_schema, aisa_quote, aisa_run). Use whenever an answer depends on outside information - news, weather, a show or film, products and prices, marketplaces, companies and people, SEO, finance and stocks, social media - or when the user asks to generate an image or video, instead of guessing, asking them to look it up, or drawing media with code.",
  },
  {
    name: "site-with-login",
    description: "Build or change a Site where people sign in or enter data that must be kept. For read-only dashboards use publish_doc with html.",
  },
] as const;

export type BuiltinSkillName = (typeof BUILTIN_SKILLS)[number]["name"];

/** The reserved names, in the order of `BUILTIN_SKILLS`. */
export const BUILTIN_SKILL_NAMES: readonly BuiltinSkillName[] = BUILTIN_SKILLS.map((skill) => skill.name);

/** Whether a folder name under `/team/skills` belongs to a built-in skill. */
export function isBuiltinSkillName(name: string): boolean {
  return (BUILTIN_SKILL_NAMES as readonly string[]).includes(name);
}
