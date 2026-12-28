import assert from "node:assert/strict";
import { describe, it } from "node:test";
import QRCode from "qrcode";

import { parseTelegramLink, parseTelegramStatus } from "@waka/protocol/telegram-link-view";

const link = "https://t.me/WakaBot?start=" + "A".repeat(31) + "_";

describe("Telegram link view", () => {
  it("accepts a link only in the shape the server builds", async () => {
    const qrImage = await QRCode.toDataURL(link, { width: 240 });
    const expiresAt = new Date().toISOString();
    assert.deepEqual(parseTelegramLink({ link, qrImage, expiresAt }), { link, qrImage, expiresAt });
    for (const bad of [
      { link: "javascript:alert(1)", qrImage, expiresAt },
      { link: "https://t.me/WakaBot?start=short", qrImage, expiresAt },
      { link: "https://evil.example/WakaBot?start=" + "A".repeat(32), qrImage, expiresAt },
      { link, qrImage: "https://evil.example/qr.png", expiresAt },
      { link, qrImage, expiresAt: "soon" },
    ]) assert.equal(parseTelegramLink(bad), null, JSON.stringify(bad));
  });

  it("keeps the bot address only while linked, and only a t.me address", () => {
    assert.deepEqual(parseTelegramStatus({ available: true, linked: true, linkedAt: "2026-12-17T08:00:00.000Z", openUrl: "https://t.me/WakaBot", pendingUntil: null }),
      { available: true, linked: true, linkedAt: "2026-12-17T08:00:00.000Z", openUrl: "https://t.me/WakaBot", pendingUntil: null });
    assert.equal(parseTelegramStatus({ available: true, linked: false, openUrl: "https://t.me/WakaBot" }).openUrl, null);
    assert.equal(parseTelegramStatus({ available: true, linked: true, openUrl: "sms:+15550001111" }).openUrl, null);
    assert.equal(parseTelegramStatus({ linked: false, pendingUntil: "2026-12-17T08:00:00.000Z" }).pendingUntil, "2026-12-17T08:00:00.000Z");
  });
});
