import { defineChannel, POST } from "eve/channels";
import type { ScheduleToFn } from "eve/schedules";
import { runTeamRequest } from "../lib/team-request-run";
import { webMemberOf } from "../lib/web-member";
import slack from "./slack";
import web from "./web";

export function requestSender(to: ScheduleToFn): Parameters<typeof runTeamRequest>[1] {
  return ({ prompt, title, auth, target }) => {
    const options = { auth, title, turnPolicy: "queue" as const };
    return "threadId" in target ? to(web, target).send(prompt, options) : to(slack, target).send(prompt, options);
  };
}

export default defineChannel({
  routes: [
    POST("/eve/v1/team-requests/:recipientId", async (request, { params, to }) => {
      const member = await webMemberOf(request);
      const started = member && await runTeamRequest(params.recipientId, requestSender(to), {
        organizationId: member.orgId, memberId: member.memberId, userId: member.userId,
      });
      return new Response(null, { status: started ? 202 : 404 });
    }),
  ],
});
