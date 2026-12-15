import { BUILTIN_SKILLS } from "@waka/db";
import { defineDynamic, defineSkill } from "eve/skills";

const aisa = defineSkill({
  description: BUILTIN_SKILLS[1].description,
  content: [
    "For current public facts, use the AIsa catalog tool web.search. To read a known public URL as Markdown, use web.markdown.",
    "When a loaded skill specifies verified AIsa tool names and argument shapes, skip aisa_search and call aisa_quote then aisa_run directly (call aisa_get_schema first only if the skill omits full arguments or a call returns invalid_arguments). Otherwise, find a matching catalog tool with aisa_search, check its exact arguments with aisa_get_schema, quote the calls with aisa_quote, then pass the same names and arguments to aisa_run. Run the smallest call that can answer the question.",
    "aisa_search includes a tool's full arguments_schema only when has_full_schema is true. When has_full_schema is false, arguments_name_list only names the arguments and is not enough to build them: call aisa_get_schema before aisa_quote.",
    "Use exact names, figures and links returned by the sources. Say which information you could not check if the available tools do not cover the request.",
  ].join("\n"),
});

// Register the fixed definition at runtime to avoid Eve baking its SKILL.md into a snapshot.
export default defineDynamic(() => aisa);
