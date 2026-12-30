import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isBlockedStarterEmailDomain, resolveStarterClaimSecrets, starterClaimHashes, starterClaimSubjects } from "./starter-claim";

it("matches alias and disposable domains and their subdomains without blocking lookalikes or legitimate mail", () => {
  const env = { WAKA_BLOCKED_STARTER_EMAIL_DOMAINS: " , More.Test, other.test " };
  for (const domain of ["SimpleLogin.COM", "alias.aleeas.com", "dralias.com", "8alias.com", "slmail.me",
    "passmail.net", "privaterelay.appleid.com", "private.icloud.com", "mailinator.com", "temp-mail.org", "sub.temp-mail.org", "a.more.test", "other.test"]) {
    assert.equal(isBlockedStarterEmailDomain(" user@" + domain + " ", env), true, domain);
  }
  for (const email of [
    undefined, null, "", "duck.com", "x@notduck.com", "x@duck.com.example", "x@example.com",
    "x@gmail.com", "x@outlook.com", "x@icloud.com", "x@proton.me", "x@yandex.ru",
    "x@mail.ru", "x@qq.com", "x@mail.build", "delivered+test@resend.dev",
    "x@uw.edu.pl", "x@pw.edu.pl", "x@agh.edu.pl",
  ]) {
    assert.equal(isBlockedStarterEmailDomain(email, env), false, String(email));
  }
});

describe("starterClaimSubjects and starterClaimHashes", () => {
  it("extracts only verified real emails and non-credential OAuth identities, excluding placeholders", () => {
    assert.deepEqual(
      starterClaimSubjects({
        email: "  Alice@Example.COM ",
        emailVerified: true,
        accounts: [
          { providerId: "credential", accountId: "u1" },
          { providerId: "google", accountId: "g-123" },
          { providerId: "aisa", accountId: "a-456" },
        ],
      }),
      ["email:alice@example.com", "oauth:aisa:a-456", "oauth:google:g-123"],
    );

    // Unverified email and placeholder domains are excluded.
    assert.deepEqual(starterClaimSubjects({ email: "alice@example.com", emailVerified: false }), []);
    assert.deepEqual(starterClaimSubjects({ email: "slack-t1-u1@slack.invalid", emailVerified: true }), []);
    assert.deepEqual(starterClaimSubjects({ email: "wa-12345@whatsapp.invalid", emailVerified: true }), []);
    assert.deepEqual(starterClaimSubjects({ email: "wa-12345@whatsapp.invalid", emailVerified: true, accounts: [{ providerId: "credential", accountId: "x" }] }), []);
  });

  it("canonicalizes Gmail and Googlemail dot and plus aliases while preserving legacy raw matches and non-Gmail addresses", () => {
    assert.deepEqual(
      starterClaimSubjects({ email: "Alice.Smith@gmail.com", emailVerified: true }),
      ["email:alice.smith@gmail.com", "email:alicesmith@gmail.com"],
    );
    assert.deepEqual(
      starterClaimSubjects({ email: "A.L.I.C.E.Smith+promo@googlemail.com", emailVerified: true }),
      [
        "email:a.l.i.c.e.smith+promo@googlemail.com",
        "email:a.l.i.c.e.smith@googlemail.com",
        "email:alicesmith@gmail.com",
      ],
    );
    assert.deepEqual(
      starterClaimSubjects({ email: "alicesmith+2@gmail.com", emailVerified: true }),
      ["email:alicesmith+2@gmail.com", "email:alicesmith@gmail.com"],
    );
    // Plain canonical Gmail emits one subject; non-Gmail addresses keep dots and plus tags intact.
    assert.deepEqual(
      starterClaimSubjects({ email: "alicesmith@gmail.com", emailVerified: true }),
      ["email:alicesmith@gmail.com"],
    );
    assert.deepEqual(
      starterClaimSubjects({ email: "alice.smith+tag@example.com", emailVerified: true }),
      ["email:alice.smith+tag@example.com"],
    );
  });

  it("supports primary and previous secret rotation without leaking raw identifiers", () => {
    const firstKey = "a".repeat(24);
    const secondKey = "b".repeat(24);
    const oldEnv = { NODE_ENV: "production", WAKA_STARTER_CLAIM_SECRET: firstKey };
    const rotatedEnv = {
      NODE_ENV: "production",
      WAKA_STARTER_CLAIM_SECRET: secondKey,
      WAKA_STARTER_CLAIM_PREVIOUS_SECRET: firstKey,
    };
    const identity = { email: "alice@example.com", emailVerified: true, accounts: [{ providerId: "google", accountId: "sub-99" }] };
    const oldHashes = starterClaimHashes(identity, oldEnv);
    const rotatedHashes = starterClaimHashes(identity, rotatedEnv);

    assert.equal(oldHashes.primaryHashes.length, 2);
    assert.equal(rotatedHashes.primaryHashes.length, 2);
    assert.notDeepEqual(rotatedHashes.primaryHashes, oldHashes.primaryHashes);
    // Lookup hashes under rotated env still include the v1 digests.
    for (const h of oldHashes.primaryHashes) {
      assert.ok(rotatedHashes.lookupHashes.includes(h));
      assert.doesNotMatch(h, /alice|example|sub-99/i);
    }
  });

  it("requires a real secret in production", () => {
    assert.throws(() => resolveStarterClaimSecrets({ NODE_ENV: "production" }), /Starter credit claim secret is unavailable/);
    assert.throws(() => resolveStarterClaimSecrets({ VERCEL: "1" }), /Starter credit claim secret is unavailable/);
  });
});
