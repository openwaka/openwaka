// Sign in with Slack reuses the deployment's Slack app. Register it and show its button only when both client ID and secret are set.

type SlackEnv = {
  SLACK_CLIENT_ID?: string;
  SLACK_CLIENT_SECRET?: string;
  [key: string]: string | undefined;
};

function filled(value: string | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

export function slackLoginEnabled(env: SlackEnv): boolean {
  return filled(env.SLACK_CLIENT_ID) && filled(env.SLACK_CLIENT_SECRET);
}
