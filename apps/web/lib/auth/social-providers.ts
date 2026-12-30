import { aisaLoginEnabled } from "./aisa";
import { appleSignInSettings } from "./apple";
import { googleLoginEnabled } from "./google";
import { slackLoginEnabled } from "./slack";
import { teamsSignInSettings } from "./teams-sign-in";

/** Which third-party sign-ins are registered. Reads the environment on the server only; the result goes to the client components of the login, invitation and join pages. */
export type SocialProviders = { aisa: boolean; google: boolean; slack: boolean; microsoft: boolean; apple: boolean };

export function socialProviders(): SocialProviders {
  return {
    aisa: aisaLoginEnabled(process.env),
    google: googleLoginEnabled(process.env),
    slack: slackLoginEnabled(process.env),
    microsoft: teamsSignInSettings() !== null,
    apple: appleSignInSettings() !== null,
  };
}
