import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { INVITE_BATCH_MAX, normalizeInviteBatch, normalizeInviteEmail, parseInviteEmails } from "./invite-emails";

describe("normalizeInviteEmail", () => {
  it("trims and lowercases valid addresses and rejects malformed or channel placeholder emails", () => {
    assert.equal(normalizeInviteEmail("  Alice@Example.COM "), "alice@example.com");
    assert.equal(normalizeInviteEmail("nope"), null);
    assert.equal(normalizeInviteEmail("  channel@WhatsApp.Invalid "), null);
    assert.equal(normalizeInviteEmail("slack-t1-u1@slack.invalid"), null);
  });
});

describe("normalizeInviteBatch", () => {
  it("counts duplicates once and refuses the whole batch for one bad entry or too many addresses", () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => `p${index}@x.com`);
    assert.deepEqual(normalizeInviteBatch([" A@x.com", "a@X.com", "b@x.com"]), { ok: true, emails: ["a@x.com", "b@x.com"] });
    assert.equal(normalizeInviteBatch(many(INVITE_BATCH_MAX)).ok, true);
    for (const raw of [null, "a@x.com", []]) assert.deepEqual(normalizeInviteBatch(raw), { ok: false, error: "invalid_input" });
    for (const raw of [["a@x.com", "nope"], ["a@x.com", 1], ["t1-u1@slack.invalid"]]) assert.deepEqual(normalizeInviteBatch(raw), { ok: false, error: "INVALID_EMAIL" });
    for (const raw of [many(INVITE_BATCH_MAX + 1), Array(201).fill("a@x.com")]) {
      assert.deepEqual(normalizeInviteBatch(raw), { ok: false, error: "invite_batch_limit", max: INVITE_BATCH_MAX });
    }
  });
});

describe("parseInviteEmails", () => {
  it("splits on commas, semicolons, spaces and new lines, lowercases and de-duplicates", () => {
    assert.deepEqual(parseInviteEmails("A@x.com, b@x.com;c@x.com\n a@X.com\tD@y.org，e@z.cn"), {
      emails: ["a@x.com", "b@x.com", "c@x.com", "d@y.org", "e@z.cn"],
      invalid: [],
    });
  });

  it("accepts pasted Name <email> entries and reports pieces that are not emails", () => {
    assert.deepEqual(parseInviteEmails("Ann Lee <ann@x.com>, bob@, carol@x"), { emails: ["ann@x.com"], invalid: ["bob@", "carol@x"] });
    assert.deepEqual(parseInviteEmails("   "), { emails: [], invalid: [] });
  });
});
