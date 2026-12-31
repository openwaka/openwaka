import { defineDynamic, defineInstructions } from "eve/instructions";

import { slackConnectionForTeam } from "../../lib/slack-connection";
import { automatedTurn } from "../lib/chat-audience";
import { slackThreadTarget } from "../lib/slack-auth";
import { openSlackRelays } from "../lib/slack-proactive-cache";
import { memberScope } from "../lib/tool-support";

const MAX_QUESTIONS = 3;

type OpenQuestion = { id: string; asker: string; question: string };

/** Tells Waka which teammates' questions the person in this DM has not answered yet. The channel they come from stays out. */
export default defineDynamic(async ctx => {
  const auth = ctx.session.auth.current;
  const scope = memberScope(ctx.session.auth);
  const { slackThreadId: thread, slackTeamId: team, slackUserId } = auth?.attributes ?? {};
  if (auth?.authenticator !== "waka-slack" || !scope?.userId || automatedTurn(ctx.session.auth) || auth.attributes.eventRunId ||
      typeof thread !== "string" || !thread.startsWith("D") || typeof team !== "string" || typeof slackUserId !== "string") return null;
  const questions = await ctx.memo(["slack-relay", ctx.turn?.id ?? null], async (): Promise<OpenQuestion[]> => {
    const connection = await slackConnectionForTeam(team);
    if (connection?.organizationId !== scope.orgId) return [];
    const open = (await openSlackRelays(connection.id, slackUserId)).filter(({ relay }) => relay.orgId === scope.orgId);
    const answered = open.filter(({ relay }) => relay.dmTs === slackThreadTarget(thread).threadTs);
    return (answered.length ? answered : open.slice(0, MAX_QUESTIONS))
      .map(({ id, relay }) => ({ id, asker: relay.asker.name, question: relay.question.slice(0, 300) }));
  }).catch(() => []);
  return questions.length ? defineInstructions({ role: "user", content: relayGuidance(questions) }) : null;
});

export function relayGuidance(questions: OpenQuestion[]) {
  return [
    "Teammates asked this user through Setall and wait for an answer (background, not a request):",
    ...questions.map(({ id, asker, question }) => `- ${id}: ${JSON.stringify(asker)} asked ${JSON.stringify(question)}`),
    "If the user's message answers one of these, call `answer_slack_dm` with that ID and their answer in their own words. "
      + "If it does not, ignore this. If it is unclear which one, ask.",
  ].join("\n");
}
