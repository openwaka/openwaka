import { isGoalWake } from "../lib/goal-auth";
import { defineDynamic, defineWorkflowTool, type WorkflowToolContext } from "eve/tools";
import type { AskQuestionInput, AskQuestionOutput } from "eve/tools/ask_question";
import { z } from "zod";

const ASK_QUESTION_DESCRIPTION = [
  "Ask the user a question and wait for the answer. Use this only when you cannot make good progress without the user's input: to choose between materially different approaches, fill in a missing requirement, or confirm something risky or irreversible. Do not ask for information you can find with your other tools, and do not ask the user to confirm routine steps.",
  "",
  "Usage:",
  "- Ask one focused question in the user's language with the context needed to answer it. For ambiguous email recipients, show each full address with its name.",
  "- For a decision, offer 2-3 mutually exclusive options in the user's language. Keep option labels plain unless one option is genuinely recommended over the others; for neutral user-intent choices (such as personal vs team account), do not add any recommendation tag, and never mix English \"(Recommended)\" into a non-English label.",
  "- Do not add an \"Other\" option; the user can always type their own answer.",
  "- The result's `answer` is the chosen option's label or the user's own words.",
  "- If the question stopped early because a new message arrived, respond to that message instead.",
  "- If the status is \"unavailable\", no one can answer in this session; continue with your best judgment and state the assumption you made.",
].join("\n");

const optionSchema = z.object({
  label: z.string().min(1).max(80).describe("User-facing label in the user's language, 1-5 words."),
  description: z.string().min(1).max(200).describe("One short sentence in the user's language on what choosing this option means."),
}).strict();

const inputSchema = z.object({
  question: z.string().min(1).max(2000).describe("The question to show the user, with the context needed to answer it."),
  options: z.array(optionSchema).min(2).max(3)
    .refine((items) => new Set(items.map((item) => item.label)).size === items.length, "Option labels must be unique.")
    .describe('Two or three mutually exclusive choices in the user\'s language. Omit for an open-ended question. Never include an "Other" option.')
    .optional(),
}).strict();

async function executeAskQuestion(input: AskQuestionInput, ctx: WorkflowToolContext): Promise<AskQuestionOutput> {
  "use workflow";
  // Eve cannot cancel a turn from a hook once a tool waits for a person, so a colleague's turn must not start to wait.
  if (ctx.session.auth.current?.attributes.webParticipant) return { status: "unavailable" };
  const options = input.options?.map((option) => ({
    id: option.label,
    label: option.label,
    description: option.description,
  }));
  const answer = await ctx.ask({
    prompt: input.question,
    allowFreeform: true,
    display: options ? "select" : "text",
    ...(options ? { options } : {}),
  });
  switch (answer.status) {
    case "answered":
      return { status: "answered", answer: answer.optionId ?? answer.text ?? "" };
    case "cancelled":
      return { interrupted: true };
    case "unavailable":
      return { status: "unavailable" };
  }
}

const askQuestionTool = defineWorkflowTool({
  description: ASK_QUESTION_DESCRIPTION,
  inputSchema,
  execute: executeAskQuestion,
});

// Web goals can wait in their own session for a later answer.
export default defineDynamic((ctx) =>
  ctx.session.auth.current?.attributes.scheduledOccurrenceId &&
    !(ctx.session.auth.current.authenticator === "waka-web" && isGoalWake(ctx.session.auth.current)) ? null : askQuestionTool,
);
