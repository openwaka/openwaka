import { docRequestUserId } from "@/lib/api/doc-access";
import { docJson } from "@/lib/api/docs-api";
import { slackLoginEnabled } from "@/lib/auth/slack";
import { slackWorkspaceForReader } from "@/lib/auth/slack-sign-in-team";
export const dynamic = "force-dynamic";

/** The Slack workspace a signed-in reader without access can enter to open this Doc. Any other case answers null. */
export async function GET(request: Request, { params }: { params: Promise<{ docId: string }> }) {
  const userId = slackLoginEnabled(process.env) ? await docRequestUserId(request) : null;
  const name = userId && await slackWorkspaceForReader((await params).docId, userId).catch((error: unknown) => {
    console.warn("[docs] Slack workspace lookup failed", error instanceof Error ? error.message : "unknown");
    return null;
  });
  return docJson({ name: name || null });
}
