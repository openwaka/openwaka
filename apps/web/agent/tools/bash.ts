import { bash, type BashToolOutput } from "eve/tools/bash";
import { defineDynamic } from "eve/tools";

import { externalOutput, summarizeResult, type OutputSession } from "../lib/external-output";
import { shellQuote, withWorkspace } from "../lib/workspace";

const workspaceBash = withWorkspace(bash, (input, directory) => ({
  ...input,
  command: directory === "/workspace" ? input.command
    : "cd " + shellQuote(directory) + " && exec setpriv --no-new-privs bash --noprofile --norc -c " + shellQuote(input.command),
}));

const SEARCH_HINT = "Use search_files for recursive grep, rg or find across a workspace.";

export function bashTool(session: OutputSession) {
  return {
    ...workspaceBash,
    description: [
      workspaceBash.description,
      "Run a skill script as the final command, without a pipeline, stderr redirection or trailing status print. The tool reports its exit code.",
      ...(process.env.VERCEL ? [SEARCH_HINT] : []),
    ].join(" "),
    toModelOutput: externalOutput<BashToolOutput>({
      session, folder: "bash",
      inline: (result, ctx) => bash.toModelOutput!(
        process.env.VERCEL && result.status === "completed" && result.exitCode === 124
          ? { ...result, stderr: result.stderr.trimEnd() + "\n" + SEARCH_HINT }
          : result, ctx,
      ),
      metadata: (result) => result.status === "completed"
        ? { status: result.status, exitCode: result.exitCode, sourceTruncated: result.truncated,
          ...(process.env.VERCEL && result.exitCode === 124 && { timeoutHint: SEARCH_HINT }) }
        : { status: result.status, pid: result.pid, outputDirectory: result.outputDirectory, sourceTruncated: result.truncated },
      summarize: ({ stdout, stderr }) => ({ stdout: summarizeResult(stdout), stderr: summarizeResult(stderr) }),
    }),
  };
}

export default defineDynamic(({ session }) => bashTool(session));
