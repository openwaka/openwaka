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

  it("keeps bare addresses before display names in input order", () => {
    assert.deepEqual(parseInviteEmails("a@x.com Team Member <b@x.com>"), {
      emails: ["a@x.com", "b@x.com"], invalid: [],
    });
    assert.deepEqual(parseInviteEmails("bad A@x.com c@x.com Team @ Work <b@x.com> a@x.com Support <invalid>"), {
      emails: ["a@x.com", "c@x.com", "b@x.com"], invalid: ["bad", "invalid"],
    });
  });

  it("reports an unfinished address before a display name and ignores an address inside a quoted name", () => {
    assert.deepEqual(parseInviteEmails("a@x.com bob@ Ann Lee <ann@x.com>"), { emails: ["a@x.com", "ann@x.com"], invalid: ["bob@"] });
    assert.deepEqual(parseInviteEmails('a@x.com "old@x.com" <new@x.com>'), { emails: ["a@x.com", "new@x.com"], invalid: [] });
    assert.deepEqual(parseInviteEmails("Team @ Work <b@x.com> Team@HQ <c@x.com>"), { emails: ["b@x.com", "c@x.com"], invalid: [] });
  });

  it("reports rejected addresses and empty brackets alongside named addresses", () => {
    assert.deepEqual(parseInviteEmails("bot@slack.invalid Team@HQ <b@x.com> c@x.com Support <>"), {
      emails: ["b@x.com", "c@x.com"], invalid: ["bot@slack.invalid", "<>"],
    });
  });

  it("accepts pasted Name <email> entries and reports pieces that are not emails", () => {
    assert.deepEqual(parseInviteEmails("Ann Lee <ann@x.com>, bob@, carol@x"), { emails: ["ann@x.com"], invalid: ["bob@", "carol@x"] });
    assert.deepEqual(parseInviteEmails("   "), { emails: [], invalid: [] });
  });
});
