import { crc32, deflateSync } from "node:zlib";
import { writeZip } from "@waka/db";
import { teamsAiNotice } from "./teams-ai";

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
    version: fileConsent ? "1.5.0" : "1.4.10",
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
        "- On openwaka.com, Setall is a paid service. Requests and scheduled tasks use your team's credits, and paid data lookups and image or video generation use more. A team admin manages credits and plans on the web, outside Teams.",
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

function chunk(type: string, data: Buffer) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4);
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

// Rasterize the dot and wink from app/icon.svg on a 64-unit canvas. The outline uses a hollow circle.
function icon(size: 192 | 32) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size);
  header.writeUInt32BE(size, 4);
  header.set([8, 6], 8); // 8-bit RGBA
  const stride = 1 + size * 4;
  const pixels = Buffer.alloc(stride * size);
  const outline = size === 32;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5) * 64 / size;
      const dy = (y + 0.5) * 64 / size;
      const coverage = (distance: number) => Math.min(1, Math.max(0, 0.5 - distance * size / 64));
      const radius = Math.hypot(dx - 32, dy - 32);
      const disk = coverage(radius - (outline ? 30 : 32));
      const eye = coverage(Math.hypot(dx - 23, dy - 32) - 6.5);
      const u = Math.min(6.5, Math.max(-6.5, dx - 41.5));
      const wink = coverage(Math.hypot(dx - 41.5 - u, dy - 29.5 - 4 * (u / 6.5) ** 2) - 2.75);
      const face = Math.max(eye, wink);
      const offset = stride * y + 1 + x * 4;
      if (outline) {
        pixels.set([255, 255, 255, Math.round(255 * Math.max(face, disk - coverage(radius - 26)))], offset);
      } else {
        pixels.set([16 + 239 * face, 41 + 214 * face, 214 + 41 * face, Math.round(255 * disk)], offset);
      }
    }
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0)),
  ]);
}

const color = icon(192);
const outline = icon(32);

export function buildTeamsAppPackage(options: Options) {
  return writeZip([
    { path: "manifest.json", bytes: Buffer.from(JSON.stringify(buildTeamsManifestJson(options))) },
    { path: "color.png", bytes: color },
    { path: "outline.png", bytes: outline },
  ]);
}
