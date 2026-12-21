import { crc32, deflateSync } from "node:zlib";
import { writeZip } from "@waka/db";

type Options = {
  appId: string;
  appOrigin: string;
  docsOrigin?: string | null;
  botName?: string;
  variant?: "scoped" | "compat";
};

export function buildTeamsManifestJson({ appId, appOrigin, docsOrigin, botName, variant = "scoped" }: Options) {
  const url = new URL(appOrigin);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("teams_https_origin_required");
  const { origin, hostname } = url;
  const domains = new Set([hostname]);
  if (docsOrigin) domains.add(new URL(docsOrigin).hostname);
  const fileConsent = Date.now() >= Date.UTC(2027, 0, 15);
  const version = { scoped: fileConsent ? "1.5.0" : "1.4.0", compat: fileConsent ? "1.5.3" : "1.4.3" }[variant];
  const roomConsent = variant === "compat"
    ? "A Microsoft admin must separately grant tenant-wide channel membership access for channel requests. With consent at installation, Waka receives messages"
    : "With consent at installation, Waka verifies channel members in this team and receives messages";
  const name = Array.from(botName?.trim() || "Waka");
  return {
    $schema: "https://developer.microsoft.com/json-schemas/teams/v1.25/MicrosoftTeams.schema.json",
    manifestVersion: "1.25",
    version,
    supportsChannelFeatures: "tier1",
    id: appId,
    name: { short: name.slice(0, 30).join(""), full: name.slice(0, 100).join("") },
    description: {
      short: "Ask Waka questions and schedule tasks in Microsoft Teams.",
      full: `After an admin links your organization and installs the app, message Waka privately or mention it in an internal group chat or channel. ${roomConsent} even without a mention to answer follow-ups for seven days after its last reply. Waka caches up to 20 recent channel posts for 24 hours to understand new questions. Review approvals in your private chat. Attach files or paste images in private chat for Waka to read. Accept a private file offer to save it to OneDrive.`,
    },
    developer: { name: "OpenWaka", websiteUrl: origin, privacyUrl: origin + "/privacy", termsOfUseUrl: origin + "/terms" },
    icons: { color: "color.png", outline: "outline.png" },
    accentColor: "#111827",
    bots: [{ botId: appId, scopes: ["personal", "team", "groupChat"], supportsFiles: true, isNotificationOnly: false }],
    permissions: ["identity", "messageTeamMembers"],
    webApplicationInfo: { id: appId, resource: "https://RscBasedStoreApp" },
    authorization: { permissions: { resourceSpecific: [
      { name: "ChannelMessage.Read.Group", type: "Application" },
      ...(variant === "scoped" ? [{ name: "ChannelMember.Read.Group", type: "Application" }] : []),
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
