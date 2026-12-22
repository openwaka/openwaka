import type { CustomApi } from "@waka/db";

export const apiMethods = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export const apiAuthTypes = ["bearer", "api_key_header", "basic", "api_key_query", "hmac"] as const;

export type CustomApiView = Pick<CustomApi, "id" | "name" | "baseUrl" | "allowedMethods" | "authType" | "authMeta" |
  "docsUrl" | "enabled" | "allowExternalChannels"> & { connected: boolean };

export function defaultApiMode(method: string) {
  return method === "GET" ? "auto" : "ask";
}
