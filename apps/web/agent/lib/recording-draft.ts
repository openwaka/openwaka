import { isSkillName } from "@waka/db";
import { z } from "zod";

export const recordingDraft = z.object({
  name: z.string().describe("Short name using lowercase English letters, digits and single hyphens, at most 64 characters"),
  description: z.string().describe("One sentence about when to use this skill"),
  body: z.string().describe("Complete Markdown instructions, without frontmatter or a surrounding code fence"),
});

// Keep Markdown and examples out of the YAML header, including multiline descriptions and YAML keywords.
export function formatRecordingDraft(draft: z.infer<typeof recordingDraft>) {
  const body = draft.body.trim();
  const description = Array.from(draft.description.replace(/\s+/g, " ").trim()).slice(0, 1024).join("");
  if (!body || !description) throw new Error("The lesson is missing its description or steps.");
  const slug = draft.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const name = isSkillName(slug) ? slug : "recorded-walkthrough";
  return ["---", "name: " + JSON.stringify(name), "description: " + JSON.stringify(description), "---", "", body].join("\n");
}
