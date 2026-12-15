import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  computeLarkSignature,
  decryptLarkPayload,
  encryptLarkPayload,
  LARK_MAX_TIMESTAMP_SKEW_SECONDS,
  parseLarkTimestampSeconds,
  verifyAndDecryptLarkWebhook,
  verifyLarkSignature,
} from "./lark-crypto";

const ENCRYPT_KEY = "test-encrypt-key-32-chars-minimum";
const VERIFY_TOKEN = "test-verification-token-secret";

function signedHeaders(rawBody: string, nowSec: number, encryptKey = ENCRYPT_KEY) {
  const timestamp = String(nowSec);
  const nonce = "nonce-12345";
  const signature = computeLarkSignature(timestamp, nonce, encryptKey, rawBody);
  return new Headers({
    "x-lark-request-timestamp": timestamp,
    "x-lark-request-nonce": nonce,
    "x-lark-signature": signature,
  });
}

describe("lark-crypto", () => {
  it("encrypts and decrypts AES-256-CBC payloads and rejects wrong keys", () => {
    const plaintext = JSON.stringify({ hello: "world", cn: "飞书测试" });
    const encrypted = encryptLarkPayload(plaintext, ENCRYPT_KEY);
    assert.equal(decryptLarkPayload(encrypted, ENCRYPT_KEY), plaintext);
    assert.throws(() => decryptLarkPayload(encrypted, "wrong-key"));
    assert.throws(() => decryptLarkPayload("short", ENCRYPT_KEY));
  });

  it("enforces SHA-256 signature and 5-minute replay window", () => {
    const nowMs = Date.parse("2026-12-14T12:00:00.000Z");
    const nowSec = Math.floor(nowMs / 1000);
    const rawBody = JSON.stringify({ encrypt: "abc" });
    const sig = computeLarkSignature(String(nowSec), "n1", ENCRYPT_KEY, rawBody);

    assert.equal(
      verifyLarkSignature({ timestamp: String(nowSec), nonce: "n1", signature: sig, encryptKey: ENCRYPT_KEY, rawBody, nowMs }),
      true,
    );
    // Stale timestamp beyond 5 minutes is rejected.
    const staleTs = String(nowSec - LARK_MAX_TIMESTAMP_SKEW_SECONDS - 10);
    const staleSig = computeLarkSignature(staleTs, "n1", ENCRYPT_KEY, rawBody);
    assert.equal(
      verifyLarkSignature({ timestamp: staleTs, nonce: "n1", signature: staleSig, encryptKey: ENCRYPT_KEY, rawBody, nowMs }),
      false,
    );
    // Tampered body is rejected.
    assert.equal(
      verifyLarkSignature({ timestamp: String(nowSec), nonce: "n1", signature: sig, encryptKey: ENCRYPT_KEY, rawBody: rawBody + " ", nowMs }),
      false,
    );

    // Go time.Time.String() timestamps sent by real card.action.trigger callbacks verify with the raw string
    // and still enforce the 5-minute replay window.
    const goTs = "2026-12-14 20:00:00.123456789 +0800 CST m=+1234567.890123456";
    assert.equal(parseLarkTimestampSeconds(goTs), nowSec);
    const goSig = computeLarkSignature(goTs, "n2", ENCRYPT_KEY, rawBody);
    assert.equal(
      verifyLarkSignature({ timestamp: goTs, nonce: "n2", signature: goSig, encryptKey: ENCRYPT_KEY, rawBody, nowMs }),
      true,
    );

    const goTsNegativeOffset = "2026-12-14 07:00:00 +0000 UTC";
    assert.equal(parseLarkTimestampSeconds("2026-12-14 07:00:00 -0500 EST"), nowSec);
    assert.equal(parseLarkTimestampSeconds(goTsNegativeOffset), nowSec - 5 * 3600);

    // Stale Go timestamp (> 5 minutes) is rejected.
    const staleGoTs = "2026-12-14 19:54:00.000000001 +0800 CST m=+10.5";
    const staleGoSig = computeLarkSignature(staleGoTs, "n2", ENCRYPT_KEY, rawBody);
    assert.equal(
      verifyLarkSignature({ timestamp: staleGoTs, nonce: "n2", signature: staleGoSig, encryptKey: ENCRYPT_KEY, rawBody, nowMs }),
      false,
    );

    // Malformed calendar dates or arbitrary strings are rejected.
    assert.equal(parseLarkTimestampSeconds("2026-02-31 12:00:00 +0000 UTC"), null);
    assert.equal(parseLarkTimestampSeconds("2026-12-14 12:00:00 +2500 UTC"), null);
    assert.equal(parseLarkTimestampSeconds("not-a-timestamp"), null);
  });

  it("verifies encrypted url_verification and rejects plaintext or wrong token", () => {
    const nowMs = Date.parse("2026-12-14T12:00:00.000Z");
    const nowSec = Math.floor(nowMs / 1000);

    // Rejects unencrypted plaintext request.
    const plain = JSON.stringify({ type: "url_verification", token: VERIFY_TOKEN, challenge: "ch_1" });
    assert.deepEqual(
      verifyAndDecryptLarkWebhook({ headers: new Headers(), rawBody: plain, encryptKey: ENCRYPT_KEY, verificationToken: VERIFY_TOKEN, nowMs }),
      { ok: false, reason: "encryption_required" },
    );

    const encrypted = encryptLarkPayload(plain, ENCRYPT_KEY);
    const rawBody = JSON.stringify({ encrypt: encrypted });

    // Valid signed url_verification succeeds.
    assert.deepEqual(
      verifyAndDecryptLarkWebhook({
        headers: signedHeaders(rawBody, nowSec),
        rawBody,
        encryptKey: ENCRYPT_KEY,
        verificationToken: VERIFY_TOKEN,
        nowMs,
      }),
      { ok: true, kind: "url_verification", challenge: "ch_1" },
    );

    // Unsigned url_verification with valid encrypted payload & token still succeeds,
    // while invalid signature headers on url_verification are rejected.
    assert.deepEqual(
      verifyAndDecryptLarkWebhook({
        headers: new Headers(),
        rawBody,
        encryptKey: ENCRYPT_KEY,
        verificationToken: VERIFY_TOKEN,
        nowMs,
      }),
      { ok: true, kind: "url_verification", challenge: "ch_1" },
    );
    assert.deepEqual(
      verifyAndDecryptLarkWebhook({
        headers: new Headers({ "x-lark-signature": "bad" }),
        rawBody,
        encryptKey: ENCRYPT_KEY,
        verificationToken: VERIFY_TOKEN,
        nowMs,
      }),
      { ok: false, reason: "invalid_signature" },
    );
  });

  it("requires valid signature, encryption, and token on real events", () => {
    const nowMs = Date.parse("2026-12-14T12:00:00.000Z");
    const nowSec = Math.floor(nowMs / 1000);
    const eventJson = JSON.stringify({
      schema: "2.0",
      header: { event_id: "ev_1", event_type: "im.message.receive_v1", token: VERIFY_TOKEN },
      event: { message: { chat_id: "oc_1" } },
    });
    const rawBody = JSON.stringify({ encrypt: encryptLarkPayload(eventJson, ENCRYPT_KEY) });

    // Missing signature rejected for real events.
    assert.deepEqual(
      verifyAndDecryptLarkWebhook({ headers: new Headers(), rawBody, encryptKey: ENCRYPT_KEY, verificationToken: VERIFY_TOKEN, nowMs }),
      { ok: false, reason: "invalid_signature" },
    );

    // Wrong verification token rejected.
    const verifiedWrongToken = verifyAndDecryptLarkWebhook({
      headers: signedHeaders(rawBody, nowSec),
      rawBody,
      encryptKey: ENCRYPT_KEY,
      verificationToken: "other-token",
      nowMs,
    });
    assert.deepEqual(verifiedWrongToken, { ok: false, reason: "invalid_token" });

    // Valid event succeeds.
    const verified = verifyAndDecryptLarkWebhook({
      headers: signedHeaders(rawBody, nowSec),
      rawBody,
      encryptKey: ENCRYPT_KEY,
      verificationToken: VERIFY_TOKEN,
      nowMs,
    });
    assert.equal(verified.ok, true);
    if (verified.ok && verified.kind === "event") {
      assert.equal((verified.payload.header as Record<string, unknown>).event_id, "ev_1");
    }
  });
});
