import { dkimSign } from "mailauth/lib/dkim/sign";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { it, mock } from "node:test";

import { hasAlignedDkim } from "./email-dkim";

it("verifies a whole signed message for exactly one matching From, with bounded DNS", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const resolver = new Resolver();
  mock.method(resolver, "resolveTxt", async () => [["v=DKIM1; k=rsa; p=" + key]]);
  const from = "member@example.org";
  const message = `From: Member <${from}>\r\nTo: waka@example.com\r\nSubject: Request\r\n\r\nHello Setall\r\n`;
  async function sign(overrides = {}, content = message) {
    const { signatures } = await dkimSign(content, { signatureData: [{
      signingDomain: "example.org", selector: "test", privateKey: privateKey.export({ type: "pkcs8", format: "pem" }), ...overrides,
    }] });
    assert.ok(signatures);
    return Buffer.from(signatures + content);
  }
  const signed = await sign();
  assert.ok(await hasAlignedDkim(signed, from, resolver));
  for (const raw of [
    await sign({ signingDomain: "other.example.org" }),
    await sign({ maxBodyLength: 3 }),
    Buffer.from(signed.toString().replace(/(h=[^;]*?)from/i, "$1sender")),
    Buffer.concat([Buffer.from("From: other@example.org\r\n"), signed]),
    await sign({}, message.replace("Member", "other@example.org, Member")),
    Buffer.concat([signed, Buffer.from("extra")]),
    Buffer.concat([Buffer.from("Subject: extra\r\n"), signed]),
  ]) assert.equal(await hasAlignedDkim(raw, from, resolver), false);
  assert.equal(await hasAlignedDkim(signed, "other@example.org", resolver), false);
  mock.method(resolver, "resolveTxt", async () => { throw Object.assign(new Error(), { code: "ETIMEOUT" }); });
  assert.equal(await hasAlignedDkim(signed, from, resolver), false);
});
