import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { slackTaskChannel } from "@/lib/api/reminder-slack-channel";
import { errorCopyKey } from "@/lib/error-copy";
import { DICTIONARY, type TranslationKey } from "@/lib/i18n";

describe("errorCopyKey", () => {
  it("maps our API codes", () => {
    assert.equal(errorCopyKey("conflict"), "errorConflict");
    assert.equal(errorCopyKey("setup_required"), "errorSetupRequired");
    assert.equal(errorCopyKey("private_chat_task"), "errorPrivateChatTask");
    assert.equal(errorCopyKey("channel_not_connected"), "remindersRunRejectedChannel");
  });

  it("maps the skill edit and upload codes", () => {
    assert.equal(errorCopyKey("invalid_skill_file"), "skillsErrorInvalidFile");
    assert.equal(errorCopyKey("not_text"), "skillsErrorNotText");
    assert.equal(errorCopyKey("too_large"), "skillsErrorTooLarge");
    assert.equal(errorCopyKey("skill_exists"), "skillsErrorExists");
    assert.equal(errorCopyKey("name_reserved"), "skillsErrorReserved");
    assert.equal(errorCopyKey("import_failed"), "errorServer");
    assert.equal(errorCopyKey("forbidden_role"), "errorForbidden");
  });

  it("explains every refusal of a Slack channel or an invitation", () => {
    // The type makes a new refusal in the API an error here until it has its copy.
    const expected: Record<Extract<Awaited<ReturnType<typeof slackTaskChannel>>, { ok: false }>["error"] | "invalid_people", TranslationKey> = {
      target_invalid: "errorInvalidInput",
      slack_channel_not_found: "errorSlackChannelNotFound",
      slack_channel_not_joined: "errorSlackChannelNotJoined",
      slack_channel_join_failed: "errorSlackChannelJoin",
      slack_channel_external: "errorSlackChannelExternal",
      slack_channel_guests: "errorSlackChannelGuests",
      slack_channel_archived: "errorSlackChannelArchived",
      slack_member_unavailable: "errorSlackMember",
      slack_missing_scope: "errorSlackPermission",
      slack_not_connected: "slackAskAdmin",
      slack_unavailable: "errorUpstream",
      invalid_people: "errorInvalidInput",
    };
    for (const [code, key] of Object.entries(expected)) assert.equal(errorCopyKey({ code, status: 400 }), key);
  });

  it("falls back to run reason codes", () => {
    assert.equal(errorCopyKey("whatsapp_not_linked"), "remindersReasonWhatsappNotLinked");
  });

  it("maps Better Auth errors by code, then by status", () => {
    assert.equal(
      errorCopyKey({ code: "USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION", status: 400, message: "User is already a member of this organization" }),
      "errorAlreadyMember",
    );
    assert.equal(errorCopyKey({ code: "YOU_ARE_NOT_ALLOWED_TO_DELETE_THIS_MEMBER", status: 403 }), "errorForbidden");
    assert.equal(errorCopyKey({ code: "invite_daily_limit", status: 429 }), "errorInviteDailyLimit");
    assert.equal(errorCopyKey({ status: 429, message: "Too many requests" }), "authErrorRateLimited");
    // Vercel WAF returns a plain-text 429. The Better Auth client retains only the status and statusText.
    assert.equal(errorCopyKey({ status: 429, statusText: "Too Many Requests" }), "authErrorRateLimited");
    assert.equal(errorCopyKey({ code: "SOMETHING_NEW", status: 503 }), "errorServer");
  });

  it("maps the sign-in code bot check and per-email limit", () => {
    assert.equal(errorCopyKey({ code: "VERIFICATION_FAILED", status: 403, message: "Captcha verification failed" }), "loginErrorBotCheck");
    assert.equal(errorCopyKey({ code: "MISSING_RESPONSE", status: 400, message: "Missing CAPTCHA response" }), "loginErrorBotCheck");
    assert.equal(
      errorCopyKey({ code: "SIGN_IN_CODE_EMAIL_LIMIT", status: 429, message: "Too many sign-in codes for this email" }),
      "loginErrorEmailCodeLimit",
    );
    // When BotID is unreachable, the captcha plugin returns 500 UNKNOWN_ERROR. Treat it as a server error and tell the user the code could not be sent.
    assert.equal(errorCopyKey({ code: "UNKNOWN_ERROR", status: 500, message: "Something went wrong" }), "errorServer");
    // Per-IP limits have no code and use the generic rate-limit message.
    assert.equal(errorCopyKey({ status: 429, message: "Too many requests. Please try again later." }), "authErrorRateLimited");
  });

  it("recognises HTTP status strings and network failures", () => {
    assert.equal(errorCopyKey("HTTP 500"), "errorServer");
    assert.equal(errorCopyKey("HTTP 404"), "errorNotFound");
    assert.equal(errorCopyKey("Failed to fetch"), "errorNetwork");
    assert.equal(errorCopyKey({ message: "Load failed" }), "errorNetwork");
    assert.equal(errorCopyKey({ code: "NETWORK_ERROR", status: 503 }), "errorNetwork");
  });

  it("never shows raw text for unknown errors", () => {
    assert.equal(errorCopyKey("not_a_real_code"), "errorGeneric");
    assert.equal(errorCopyKey({ message: "Some English message" }), "errorGeneric");
    assert.equal(errorCopyKey(undefined), "errorGeneric");
    assert.equal(errorCopyKey(null), "errorGeneric");
  });

  it("only returns keys that exist in both dictionaries", () => {
    const inputs = [
      "conflict",
      "HTTP 401",
      "oauth_incomplete",
      "invalid_skill_file",
      "invite_daily_limit",
      "invite_batch_limit",
      "not_text",
      "too_large",
      "skill_exists",
      "name_reserved",
      "INVALID_OTP",
      "SIGN_IN_CODE_NOT_SENT",
      "SIGN_IN_CODE_EMAIL_LIMIT",
      "VERIFICATION_FAILED",
      "expired_token",
      "x",
    ];
    for (const input of inputs) {
      const key = errorCopyKey(input);
      assert.ok(DICTIONARY.zh[key], key);
      assert.ok(DICTIONARY.en[key], key);
    }
  });
});
