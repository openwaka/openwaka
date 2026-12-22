import { startSlackDirectInstall } from "@/lib/api/slack-oauth";

export async function GET(request: Request) {
  return startSlackDirectInstall(request);
}
