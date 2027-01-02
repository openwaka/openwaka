// A request that stopped because its team had no credits continues by itself once credits arrive. Shared by the chat apps' specs.
import { waitFor } from "./harness.mjs";

/** How the message begins that tells the model to go on. A fake model answers with the finished work when it reads this. */
export const CONTINUES = "Credits are back. This message comes from Setall";

/** Set what is left of the team's credits: "empty", or "full" as after a top-up. */
export const setCredits = (t, team, left) =>
  t.query(`UPDATE credit_grant SET "remainingMicros" = ${left === "empty" ? 0 : '"amountMicros"'} WHERE "organizationId" = $1`, [team.id]);

/** Run the schedule that continues stopped requests. In production it runs every minute. */
export async function runSchedules(t, origin) {
  const response = await fetch(origin + "/eve/v1/dev/schedules/reminders", { method: "POST" });
  t.assert.equal(response.status, 200, await response.text());
}

/** How many of the team's requests wait for credits or are being continued. */
export async function stoppedRequests(t, team) {
  const [{ count }] = await t.query(`SELECT count(*)::int AS count FROM chat_state_cache
    WHERE CASE WHEN key_prefix = 'openwaka:stopped-request' THEN value::jsonb ->> 'orgId' END = $1`, [team.id]);
  return count;
}

/**
 * Ask in a chat app without credits, add credits, and check that Waka says once that it continues and then answers.
 * `posts()` returns the texts Waka posted in the conversation of `ask()`, so a reply anywhere else fails the test.
 */
export async function continuesAfterTopUp(t, { team, origin, ask, posts, notice, line, answer }) {
  await setCredits(t, team, "empty");
  const before = posts().length;
  await ask();
  await waitFor(() => posts().slice(before).some((text) => text.includes(notice)), { timeout: 60_000, message: "the notice that Setall goes on by itself" });
  await waitFor(async () => await stoppedRequests(t, team) === 1, { message: "the request to be saved" });
  const stopped = posts().length;
  await runSchedules(t, origin);
  t.assert.equal(posts().length, stopped, "nothing starts without credits");

  await setCredits(t, team, "full");
  await runSchedules(t, origin);
  await waitFor(() => posts().slice(stopped).some((text) => text.includes(answer)), { timeout: 90_000, message: "the finished request" });
  const said = posts().slice(stopped);
  t.assert.deepEqual([line, answer].map((part) => said.filter((text) => text.includes(part)).length), [1, 1], said.join("\n---\n"));
  t.assert.ok(said.findIndex((text) => text.includes(line)) < said.findIndex((text) => text.includes(answer)), "the line comes before the answer");
  await waitFor(async () => await stoppedRequests(t, team) === 0, { message: "the request to be finished" });
  await runSchedules(t, origin);
  t.assert.equal(posts().length, stopped + said.length, "it continues once");
}
