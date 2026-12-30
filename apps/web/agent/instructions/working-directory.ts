import { defineDynamic, defineInstructions } from "eve/instructions";

import { memberScope } from "../lib/tool-support";
import { worksInSession } from "../lib/workspace";

// instructions.md names the directory of a deployment with mounted storage.
export default defineDynamic(async ctx => memberScope(ctx.session.auth) && await worksInSession(ctx).catch(() => false)
  ? defineInstructions({ content: "In this chat, relative paths start from /workspace, not /member/workspace." }) : null);
