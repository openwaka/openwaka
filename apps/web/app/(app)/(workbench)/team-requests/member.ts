import { headers } from "next/headers";
import { webMemberOf } from "@/agent/lib/web-member";

export async function requestActor() {
  const member = await webMemberOf(new Request("http://workbench.local", { headers: await headers() }));
  return member && { memberId: member.memberId, organizationId: member.orgId, userId: member.userId };
}
