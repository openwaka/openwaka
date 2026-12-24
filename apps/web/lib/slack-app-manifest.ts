// The deployment manifest's bot scopes are checked against this list in slack-connection.test.ts.
export const SLACK_BOT_SCOPES = [
  "app_mentions:read", "assistant:write", "canvases:read", "canvases:write", "channels:history", "channels:join", "channels:manage",
  "channels:read", "chat:write", "files:read",
  "files:write", "groups:history", "groups:read", "groups:write", "im:history", "im:read", "lists:read", "lists:write", "mpim:history", "mpim:read",
  "mpim:write", "reactions:read", "reactions:write", "search:read.files", "search:read.public", "search:read.users", "users:read", "users:read.email",
] as const;
