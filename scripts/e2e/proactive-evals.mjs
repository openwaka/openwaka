import { startLocalEvals } from "./slack-evals.mjs";

/** The local Slack fixtures with real Gateway inference, for the routines and out-of-office cover. */
export async function startProactiveEvals() {
  const key = process.env.AI_GATEWAY_API_KEY, oidc = !key && process.env.VERCEL_OIDC_TOKEN;
  if (!oidc) return startLocalEvals("live");
  if (JSON.parse(Buffer.from(oidc.split(".")[1], "base64url")).environment !== "development")
    throw new Error("Expected development Gateway OIDC");
  // startLocalEvals requires a value in the key slot. Emptying it again lets the SDK use its own OIDC path.
  process.env.AI_GATEWAY_API_KEY = oidc;
  return startLocalEvals("live", { services: { AI_GATEWAY_API_KEY: "" } });
}
