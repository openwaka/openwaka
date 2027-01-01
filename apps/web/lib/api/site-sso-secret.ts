import { createHmac } from "node:crypto";
import { databaseSecret } from "@waka/db";

export function siteSsoSecret(docId: string, env: NodeJS.ProcessEnv = process.env) {
  const root = env.BETTER_AUTH_SECRET?.trim() || databaseSecret("site-sso", env) || env.CHANNEL_SECRET_KEY?.trim();
  return root ? createHmac("sha256", root).update("waka-site-sso-v1:" + docId).digest("hex") : null;
}
