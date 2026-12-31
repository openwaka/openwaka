import assert from "node:assert/strict";
import { after, test } from "node:test";
import { db } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import type { NewTask, TaskList } from "@waka/protocol/api";

import { GET, POST } from "../../app/api/orgs/[orgId]/reminders/route";
import { setSessionResolverForTests } from "../auth/session-user";

after(() => db.$client.end());

test("the task list also says when each active task runs in the asked time", async (t) => {
  const orgId = await makeTestOrg(), user = await makeTestUser();
  await makeTestMember(orgId, user);
  setSessionResolverForTests(async () => user);
  t.after(async () => {
    setSessionResolverForTests();
    await dropTestOrgs([orgId]);
    await dropTestUsers([user]);
  });
  const params = { params: Promise.resolve({ orgId }) };
  const read = async (query = "") => {
    const response = await GET(new Request(`http://localhost/${query}`), params);
    return { status: response.status, body: await response.json() as TaskList };
  };
  const response = await POST(new Request("http://localhost", { method: "POST", body: JSON.stringify({
    title: "Store sales", instruction: "Look up yesterday's sales", platform: "web", schedule: { kind: "weekly", time: "08:30", weekdays: [1, 2, 3, 4, 5, 6, 7] },
  }) }), params);
  assert.equal(response.status, 201);
  const { reminder } = await response.json() as NewTask;

  assert.equal("upcoming" in (await read()).body, false);
  const from = new Date(), to = new Date(from.getTime() + 7 * 86_400_000);
  const { body } = await read(`?from=${from.toISOString()}&to=${to.toISOString()}`);
  assert.equal(body.upcoming?.length, 1);
  assert.equal(body.upcoming[0]!.id, reminder.id);
  assert.equal(body.upcoming[0]!.at.length, 7);
  assert.equal(body.upcoming[0]!.at[0], body.items[0]!.nextRunAt);

  for (const query of [`?from=${from.toISOString()}`, "?from=a&to=b", `?from=${to.toISOString()}&to=${from.toISOString()}`, `?from=2026-01-01&to=2026-02-01`]) {
    assert.equal((await read(query)).status, 400, query);
  }
});
