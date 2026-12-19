import assert from "node:assert/strict";
import { test } from "node:test";
import { inlineTeamsImage } from "./teams-delivery";

test("Teams inline images use the detected raster type, never an external URL", () => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const data = Buffer.from(png, "base64");
  const file = { filename: "photo.jpg", data };
  assert.deepEqual(inlineTeamsImage(file), { name: file.filename, contentType: "image/png", contentUrl: "data:image/png;base64," + png });
  assert.equal(inlineTeamsImage({ ...file, data: Buffer.from("<svg/>") }), undefined);
  assert.equal(inlineTeamsImage({ ...file, data: data.subarray(0, 9) }), undefined);
  assert.equal(inlineTeamsImage({ ...file, data: Buffer.concat([data, Buffer.alloc(1024 * 1024)]) }), undefined);
  data.writeUInt32BE(1024, 16);
  assert.ok(inlineTeamsImage(file));
  data.writeUInt32BE(1025, 20);
  assert.equal(inlineTeamsImage(file), undefined);
});
