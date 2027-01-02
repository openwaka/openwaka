import { writeZip } from "@waka/db";
import { teamsAiNotice } from "./teams-ai";
import { TEAMS_COLOR_ICON, TEAMS_OUTLINE_ICON } from "./teams-icons";

type Options = { appId: string; packageId?: string | null; appOrigin: string; docsOrigin?: string | null; botName?: string };

export function buildTeamsManifestJson({ appId, packageId, appOrigin, docsOrigin, botName }: Options) {
  const url = new URL(appOrigin);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("teams_https_origin_required");
  const { origin, hostname } = url;
  const domains = new Set([hostname]);
  if (docsOrigin) domains.add(new URL(docsOrigin).hostname);
  const fileConsent = Date.now() >= Date.UTC(2027, 0, 15);
  const name = Array.from(botName?.trim() || "Setall");
  return {
    $schema: "https://developer.microsoft.com/json-schemas/teams/v1.25/MicrosoftTeams.schema.json",
    manifestVersion: "1.25",
    version: fileConsent ? "1.5.1" : "1.4.12",
    supportsChannelFeatures: "tier1",
    id: packageId ?? appId,
    name: { short: name.slice(0, 30).join(""), full: name.slice(0, 100).join("") },
    description: {
      // The Teams Store listing must use the same text.
      short: "Your AI coworker in Microsoft Teams for documents, files and scheduled tasks.",
      full: [
        "Setall is an AI coworker for agencies, e-commerce brands and software teams that work in Microsoft Teams. Ask for a draft, a summary or a recurring report and get it in the same conversation.",
        "**What you can do**",
        "- Message Setall privately, attach a document or image, and ask for a summary or a draft.\n" +
        "- Mention @Setall in an internal channel or group chat to turn a discussion into action items.\n" +
        "- Schedule reminders and reports. Setall posts them in the conversation where you set them up.\n" +
        "- Review sensitive actions before Setall runs them, in the internal channel or group chat where you asked or in your private chat.",
        "**Before you start**",
        `- One-time setup by an admin: a Microsoft Teams Administrator or Global Administrator needs a Setall account ([sign up or sign in](${origin}/login)) and must [connect your organization](${origin}/setup?app=teams) as a Setall team admin before anyone can use Setall.\n` +
        "- After that, colleagues don't need to sign up. They can message Setall in Teams, unless an admin limits who can use it.\n" +
        "- On setall.com, Setall is a paid service. Requests and scheduled tasks use your team's credits, and paid data lookups and image or video generation use more. A team admin manages credits and plans on the web, outside Teams.",
        "**Good to know**",
        "- Setall is for people in your organization. Guests can't use it, and shared channels and chats with external participants aren't supported.\n" +
        "- With consent at installation, Setall receives all new messages in that team or group chat, including those without a mention, so it can answer follow-ups. It keeps up to 20 recent messages per conversation for 24 hours, and reads earlier ones only when someone asks, an automation needs them or Setall checks on open work.\n" +
        "- On working days, Setall checks a team's standard channels for stuck work and may post one short message or reply without being asked. A Setall team admin can pause this on the web.\n" +
        "- " + teamsAiNotice.en,
        `[Get help](${origin}/support)`,
      ].join("\n\n"),
    },
    developer: { name: "Setall", websiteUrl: origin, privacyUrl: origin + "/privacy", termsOfUseUrl: origin + "/terms" },
    icons: { color: "color.png", outline: "outline.png" },
    accentColor: "#111827",
    bots: [{ botId: appId, scopes: ["personal", "team", "groupChat"], supportsFiles: true, isNotificationOnly: false }],
    permissions: ["identity", "messageTeamMembers"],
    webApplicationInfo: { id: appId, resource: "https://RscBasedStoreApp" },
    authorization: { permissions: { resourceSpecific: [
      { name: "ChannelMessage.Read.Group", type: "Application" },
      { name: "ChannelMember.Read.Group", type: "Application" },
      { name: "ChatMessage.Read.Chat", type: "Application" },
      // Teams rejects this declaration before the file consent rollout.
      ...(fileConsent ? [{ name: "File.ReadWriteSelected.User", type: "Application" }] : []),
    ] } },
    validDomains: [...domains],
  };
}

export function buildTeamsAppPackage(options: Options) {
  return writeZip([
    { path: "manifest.json", bytes: Buffer.from(JSON.stringify(buildTeamsManifestJson(options))) },
    { path: "color.png", bytes: TEAMS_COLOR_ICON },
    { path: "outline.png", bytes: TEAMS_OUTLINE_ICON },
  ]);
}
