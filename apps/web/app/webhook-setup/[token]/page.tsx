import { headers } from "next/headers";
import { authBaseURL } from "@/lib/auth/origin";
import { resolveRequestUserId } from "@/lib/auth/session-user";
import { webhookSetup } from "@waka/db";
import { Reveal } from "./reveal";

export default async function WebhookSetupPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const userId = await resolveRequestUserId(new Request(authBaseURL(), { headers: await headers() }));
  const initial = userId ? (await webhookSetup(token, userId, false)).state : "login";
  return <Reveal key={token} token={token} initial={initial} />;
}
