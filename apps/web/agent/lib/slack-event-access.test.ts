import assert from "node:assert/strict";
import { after, test } from "node:test";
import { db } from "@waka/db";
import { readableSlackSource, slackEventMessage } from "./slack-event-access";
import { slackWorkspace } from "./slack-room-fixture";

after(() => db.$client.end());

test("only original channel messages by people reach listeners", () => {
  const event = { type: "message", user: "USER", channel: "CSALES", text: "Hello", ts: "123.45" };
  assert.equal(slackEventMessage(event, "UBOT")?.text, event.text);
  for (const change of [{ bot_id: "B" }, { app_id: "A" }, { subtype: "bot_message" }, { user: "UBOT" },
    { user: "USLACKBOT" }, { subtype: "message_changed" }, { channel: "DDM" }, { type: "app_mention" }]) {
    assert.equal(slackEventMessage({ ...event, ...change }, "UBOT"), null);
  }
});

test("Slack access is checked against the owner and current internal audience", async t => {
  const { orgId, memberId, room } = await slackWorkspace(t);
  const read = (id = memberId, channel = "CPUBLIC") => readableSlackSource(orgId, id, channel);
  assert.equal((await read())?.slackChannelId, "CPUBLIC");
  assert.equal(await read("someone-else"), null);
  assert.equal(await read(memberId, "CPRIVATE"), null);
  room.members.push("USENDER");
  assert.equal((await read(memberId, "CPRIVATE"))?.slackChannelId, "CPRIVATE");
  room.external = true;
  assert.equal(await read(), null);
  room.external = false;
  room.guest = true;
  assert.equal(await read(), null);
  room.guest = false;
  room.unavailable = true;
  assert.equal(await read(), null);
});
