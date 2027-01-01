import { randomUUID } from "node:crypto";
import { readFile } from "eve/tools/read_file";
import { defineTool } from "eve/tools";
import { chatFileLink } from "@waka/protocol/chat-media";

import { authBaseURL } from "../../lib/auth/origin";
import { privateGoalAfterSharing } from "../lib/goal-history";
import { fetchWebUpload } from "../lib/web-uploads";
import { withWorkspace, workspacePath } from "../lib/workspace";

const local = withWorkspace(readFile, (input, directory, team) => ({
  ...input,
  filePath: workspacePath(input.filePath, directory, team),
}));

export default defineTool({
  ...local,
  async *execute(input, ctx) {
    const link = input.filePath;
    if (/^https?:/.test(link) && chatFileLink(link, authBaseURL()) && !ctx.session.parent) {
      const url = new URL(link);
      const owner = await privateGoalAfterSharing(ctx.session.auth.current);
      if (owner && url.searchParams.get("chat") === owner.chat && url.searchParams.has("share") &&
          url.pathname.startsWith("/api/orgs/" + encodeURIComponent(owner.orgId) + "/files/")) {
        // Materialize only authenticated conversation objects. The URL is never fetched over the network.
        const file = await fetchWebUpload("waka-upload:" + link, ctx);
        if (!file) throw new Error("This goal file is unavailable.");
        const path = "/tmp/" + randomUUID() + "-" + file.filename.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-128);
        await (await ctx.getSandbox()).writeFiles({ files: [{ path, content: file.bytes }], signal: ctx.abortSignal });
        input = { ...input, filePath: path };
      }
    }
    const result = await local.execute(input, ctx);
    if (Symbol.asyncIterator in result) yield* result;
    else yield result;
  },
});
