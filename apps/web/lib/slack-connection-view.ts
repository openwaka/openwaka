import type { TranslationKey } from "@/lib/i18n";

/** The team's Slack connection as `GET/PATCH/DELETE /api/orgs/{orgId}/channels/slack` return it. */
export type SlackConnection = {
  /** The deployment has a Slack app (client ID, client secret and signing secret). */
  configured: boolean;
  connected: boolean;
  workspaceName: string | null;
  connectedAt: string | null;
  /** Who added Waka to the workspace. Only admins get it. */
  createdBy: string | null;
  canManage: boolean;
  /** Where "Add to Slack" navigates: our install route, which redirects to Slack. Only admins of a configured deployment get it. */
  installUrl: string | null;
  /** Direct Slack app_redirect link targeting the connected workspace and Waka app. Available to every member when connected. */
  openUrl: string | null;
  /** Whether the per-channel external permissions UI is enabled for this team. */
  externalPermissionsEnabled: boolean;
  /** Workspace-wide switch for operating in Slack Connect external channels. */
  allowExternalChannels: boolean;
  /** Workspace-wide default letting external participants prompt Waka in external channels without their own setting. */
  defaultAllowExternalPrompt: boolean;
  allowTeamAccountsInChannels: boolean;
  /** Waka reads new posts without an @mention in every internal channel that has no setting of its own. */
  replyWithoutMention: boolean;
};

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : null);
const SLACK_ID = /^[A-Za-z0-9_-]+$/;

function validSlackOpenUrl(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.origin !== "https://slack.com" || url.pathname !== "/app_redirect") return null;
    const app = url.searchParams.get("app") ?? "";
    const team = url.searchParams.get("team") ?? "";
    if (!SLACK_ID.test(app) || !SLACK_ID.test(team)) return null;
    return `https://slack.com/app_redirect?${new URLSearchParams({ app, team })}`;
  } catch {
    return null;
  }
}

/** Reads a response body; null when it isn't the shape above, so the card shows an error instead of guessing. */
export function parseSlackConnection(body: unknown): SlackConnection | null {
  if (!body || typeof body !== "object") return null;
  const value = body as Record<string, unknown>;
  if (typeof value.configured !== "boolean" || typeof value.connected !== "boolean" || typeof value.canManage !== "boolean") return null;
  const installUrl = text(value.installUrl);
  return {
    configured: value.configured,
    connected: value.connected,
    workspaceName: value.connected ? text(value.workspaceName) : null,
    connectedAt: value.connected ? text(value.connectedAt) : null,
    createdBy: value.connected ? text(value.createdBy) : null,
    canManage: value.canManage,
    // Same-origin paths only: the button is a plain link, so anything else would send the admin off-site.
    installUrl: installUrl && /^\/(?![/\\])/.test(installUrl) ? installUrl : null,
    openUrl: value.connected ? validSlackOpenUrl(text(value.openUrl)) : null,
    externalPermissionsEnabled: typeof value.externalPermissionsEnabled === "boolean" ? value.externalPermissionsEnabled : false,
    allowTeamAccountsInChannels: value.allowTeamAccountsInChannels !== false,
    replyWithoutMention: value.replyWithoutMention !== false,
    allowExternalChannels: typeof value.allowExternalChannels === "boolean" ? value.allowExternalChannels : true,
    defaultAllowExternalPrompt: value.defaultAllowExternalPrompt === true,
  };
}

/** Where `GET /api/slack/oauth/callback` (and the install route) send the browser back to: `/channels?slack=<result>`, or `/setup?slack=<result>` when it started there. */
const RESULTS = {
  connected: "slackResultConnected",
  denied: "slackResultDenied",
  invalid_state: "slackResultInvalidState",
  forbidden: "slackResultForbidden",
  workspace_taken: "slackResultWorkspaceTaken",
  wrong_workspace: "slackResultWrongWorkspace",
  exchange_failed: "slackResultExchangeFailed",
  not_configured: "slackResultNotConfigured",
  email_required: "slackResultEmailRequired",
  sign_in_required: "slackResultSignInRequired",
  team_limit: "slackResultTeamLimit",
} as const satisfies Record<string, TranslationKey>;

export type SlackResultNotice = { key: TranslationKey; ok: boolean; result?: keyof typeof RESULTS };

/** The notice for `?slack=<result>`; null for no or an unknown result, which is dropped silently. */
export function slackResultNotice(result: string | null | undefined): SlackResultNotice | null {
  if (!result || !Object.hasOwn(RESULTS, result)) return null;
  const code = result as keyof typeof RESULTS;
  return { key: RESULTS[code], ok: code === "connected", result: code };
}

/** The sign-in page's notice for an install that ended there (`/login?slack=<result>`). Null for no, an unknown or a successful result. */
export function slackLoginNotice(result: string | null | undefined): TranslationKey | null {
  // Someone signed out cannot disconnect the other team, so say how to get into it instead.
  if (result === "workspace_taken") return "loginSlackWorkspaceTaken";
  const notice = slackResultNotice(result);
  return notice && !notice.ok ? notice.key : null;
}
