import type { CustomApi } from "@waka/db";

export const apiMethods = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export const apiAuthTypes = ["bearer", "api_key_header", "basic", "api_key_query", "hmac"] as const;

export type CustomApiView = Pick<CustomApi, "id" | "name" | "baseUrl" | "allowedMethods" | "authType" | "authMeta" |
  "docsUrl" | "enabled" | "allowExternalChannels"> & {
  connected: boolean;
  scope: "team" | "personal";
  canManage: boolean;
  pausedByAdmin?: boolean;
};

/** What a method that nobody set does. "auto" runs a read, and any other request once the person asked for it. Nothing tells whether an API can restore what it deletes. */
export function defaultApiMode(method: string) {
  return method === "DELETE" ? "ask" : "auto";
}
