import assert from "node:assert/strict";
import { test } from "node:test";
import { needsHumanReview } from "./connector-approval";
import { connectorDecisionState } from "./connector-decision";

const call = { service: "mail", action: "mail.send_email", kind: "write" as const, input: {} };
const owner = { from: "owner" as const, text: "Send the count" };

test("a decision needs the person's words or a complete approved plan", () => {
  const reply = { from: "waka" as const, text: "x".repeat(5000) };
  assert.equal(connectorDecisionState(call, []), null);
  assert.equal(connectorDecisionState(call, [owner, reply]), null);
  assert.equal(connectorDecisionState(call, [{ from: "owner", text: "  " }]), null);
  const goal = { title: "Count", plan: ["Check the count", "Send it to the desk"], doneWhen: "Delivered" };
  const state = connectorDecisionState(call, [owner, reply, { ...owner, text: "Just once" }], goal)!;
  assert.match(state, /^The goal the owner approved:\nTitle: Count\nPlan:\n1. Check the count\n2. Send it to the desk\nDone when: Delivered/);
  assert.match(state, /Waka: x+\nOwner: Just once\n\nWaka is working/);
  assert.equal(state.includes(owner.text), false);
  assert.ok(state.split("\n\nWaka is working")[0].length <= 4000);
  assert.equal(connectorDecisionState(call, [], { ...goal, plan: ["x".repeat(4000)] }), null);
  assert.match(connectorDecisionState(call, [], goal)!, /\n\(none\)\n\nWaka is working/);
});

test("shorten only oversized prose, keeping the complete target and an explicit count", () => {
  const show = (input: Record<string, unknown>) => connectorDecisionState({ ...call, input }, [owner])?.split("\nInput: ")[1];
  const to = "desk@example.test", short = "a".repeat(500);
  assert.equal(show({ to, body: short }), JSON.stringify({ to, body: short }));
  for (const field of ["body", "text", "message", "description", "note", "comment", "html", "markdown"]) {
    assert.equal(show({ to, data: [{ [field]: "🌱".repeat(1600) }] }),
      JSON.stringify({ to, data: [{ [field]: "🌱".repeat(300) + "…[+1300 chars]" }] }));
  }
  for (const field of ["to", "subject", "messageId", "file", "content"]) assert.equal(show({ [field]: "x".repeat(1500) }), undefined);
  assert.equal(show({ to: "x".repeat(1200), body: "x".repeat(1000) }), undefined);
});

test("a public service, sharing or an unknown operation needs a person before scoring", () => {
  for (const id of ["linkedin.send_message", "x.create_post", "youtube.create_comment", "wordpress.delete_post",
    "drive.permissions.create", "drive.create_sharing_link", "repo.add_collaborator", "chat.add_users_to_channel",
    "blog.posts.create", "blog.publish_post", "mail.send_draft", "mail.reply_all", "mail.send_to_group"]) {
    assert.equal(needsHumanReview({ service: id.split(".")[0], operationType: "write" }, id), true, id);
  }
  assert.equal(needsHumanReview({}, "shop.send_mail"), true);
  assert.equal(needsHumanReview({ operationType: "destructive" }, "drive.trash_file"), false);
  assert.equal(needsHumanReview({ operationType: "write" }, "mail.send_email", { to: "desk@example.test" }), false);
});
