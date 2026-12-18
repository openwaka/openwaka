import { defineDynamic, defineTool } from "eve/tools";

import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { chatAudience, turnChatAudience } from "../lib/chat-audience";
import { hasSlackReview } from "../lib/slack-external-review";
import { hasTeamsReview } from "../lib/teams-external-review";
import { sandboxSpace } from "../lib/workspace";
import { searchInput, searchWorkspaceFiles } from "../lib/workspace-search";

const searchFiles = defineTool({
  description: "Search workspace filenames or matching lines in small UTF-8 text files. Use for recursive workspace searches. If the answer is already in this conversation, answer from it; don't search files.",
  inputSchema: searchInput,
  async execute(input, ctx) {
    if ((await hasSlackReview(ctx.session, ctx.session.turn?.id) || await hasTeamsReview(ctx.session, ctx.session.turn?.id)) && (await chatAudience(ctx.session.auth)).audience !== "external") throw new Error("Team resources are unavailable in this chat.");
    const space = await sandboxSpace(ctx.session.auth);
    return searchWorkspaceFiles(workspaceBlobStore(process.env, space.organizationId).objects(), space, searchInput.parse(input), ctx.abortSignal);
  },
});

// Local Docker sessions keep their files in the sandbox rather than the object store.
export default defineDynamic(async (ctx) => {
  if (!process.env.VERCEL) return null;
  const room = await turnChatAudience(ctx);
  return room.teamAllowed && (room.audience === "external" || (!await hasSlackReview(ctx.session, ctx.turn?.id) && !await hasTeamsReview(ctx.session, ctx.turn?.id))) ? searchFiles : null;
});
