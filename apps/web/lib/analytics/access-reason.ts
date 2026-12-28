/** Only closed product categories leave the application. */
export function accessFailureReason(error: unknown) {
  const { code, status } = (error && typeof error === "object" ? error : {}) as { code?: unknown; status?: unknown };
  switch (code) {
    case "OTP_EXPIRED": return "expired";
    case "INVITATION_INVALID": case "INVITATION_NOT_FOUND": return "invalid";
    case "USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION": return "already_member";
    case "USER_TEAM_LIMIT_REACHED": case "TEAM_LIMIT_REACHED": case "invite_daily_limit":
    case "SIGN_IN_CODE_EMAIL_LIMIT": case "INVITATION_LIMIT_REACHED": case "YOU_HAVE_REACHED_THE_MAXIMUM_NUMBER_OF_ORGANIZATIONS":
    case "invite_batch_limit": case "ORGANIZATION_MEMBERSHIP_LIMIT_REACHED": case "TOO_MANY_ATTEMPTS": return "limit";
    case "INVALID_EMAIL": case "INVALID_OTP": case "invalid_input": return "invalid";
    case "FRESH_SESSION_REQUIRED": return "expired";
    case "VERIFICATION_FAILED": case "MISSING_RESPONSE": case "YOU_ARE_NOT_ALLOWED_TO_INVITE_USER_WITH_THIS_ROLE": return "forbidden";
    case "YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION": case "EMAIL_NOT_VERIFIED":
    case "EMAIL_VERIFICATION_REQUIRED_BEFORE_ACCEPTING_OR_REJECTING_INVITATION":
    case "INVALID_EMAIL_OR_PASSWORD": case "account_not_linked": case "account_already_linked_to_different_user": return "account";
    case "SIGN_IN_CODE_NOT_SENT": return "unavailable";
  }
  if (status === 429) return "limit";
  if (status === 401 || status === 403) return "forbidden";
  if (typeof status === "number" && status >= 500) return "unavailable";
  return "other";
}
