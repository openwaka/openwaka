import { billingEnabled, isPaidOrganization } from "@waka/db";
import { z } from "zod";

type Env = Record<string, string | undefined>;

export function readEmailChannelSettings(env: Env = process.env) {
  const fromAddress = env.WAKA_EMAIL_ADDRESS?.trim().toLowerCase();
  const inboundAddress = env.WAKA_EMAIL_INBOUND_ADDRESS?.trim().toLowerCase() || fromAddress;
  const webhookSecret = env.WAKA_EMAIL_WEBHOOK_SECRET?.trim() || env.RESEND_WEBHOOK_SECRET?.trim();
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!fromAddress || !inboundAddress || !z.email().safeParse(fromAddress).success ||
      !z.email().safeParse(inboundAddress).success || !webhookSecret || !apiKey) return null;
  return { fromAddress, inboundAddress, webhookSecret, apiKey };
}

export type EmailSettings = NonNullable<ReturnType<typeof readEmailChannelSettings>>;

export function emailChannelConfigured(env: Env = process.env) {
  return Boolean(readEmailChannelSettings(env) && (env.WAKA_EMAIL_ORGS ?? "").trim());
}

export async function emailEnabledForOrg(
  organizationId: string, env: Env = process.env, checkPaid: (id: string) => Promise<boolean> = isPaidOrganization,
) {
  if (!readEmailChannelSettings(env)) return false;
  const teams = (env.WAKA_EMAIL_ORGS ?? "").split(",").map(id => id.trim()).filter(Boolean);
  if (teams.includes("*") || teams.includes(organizationId)) return true;
  return teams.includes("paid") && (!billingEnabled(env) || await checkPaid(organizationId));
}
