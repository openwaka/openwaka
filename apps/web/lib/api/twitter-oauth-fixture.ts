import type { ServiceDetail } from "@waka/connector-client";

/** OAuth fields from the hosted X service details on 2026-12-17, limited to what Waka reads. The recording excludes secrets and tokens. */
export const TWITTER_REQUESTED_SCOPES = [
  "users.read", "tweet.read", "space.read", "bookmark.read", "like.read", "tweet.write", "tweet.moderate.write", "media.write", "follows.read",
  "mute.read", "list.read", "follows.write", "like.write", "bookmark.write", "mute.write", "list.write", "dm.read", "dm.write", "offline.access",
] as const;

export function twitterDetail(): ServiceDetail {
  return {
    service: "twitter",
    displayName: "X (Twitter)",
    searchAliases: [],
    iconUrl: null,
    homepageUrl: "https://x.com",
    categories: [{ id: "social", displayName: "Social" }],
    authTypes: ["oauth2"],
    apiKeyConfig: null,
    customCredentialConfig: null,
    oauthClientConfig: {
      service: "twitter",
      clientConfigPolicy: "user_required",
      configured: false,
      nextConnectSource: "unconfigured",
      clientConfigFields: [
        {
          key: "requestedScopes",
          location: "extra",
          inputType: "string_array",
          required: true,
          connectOnly: true,
          defaultValue: [...TWITTER_REQUESTED_SCOPES],
        },
        { key: "appBearerToken", location: "secretExtra", required: false },
      ],
    },
  };
}
