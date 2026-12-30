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
  const message = `From: Member <${from}>\r\nTo: waka@example.com\r\nSubject: Request\r\n\r\nHello Waka\r\n`;
  async function sign(overrides = {}, content = message, timing = {}) {
    const { signatures } = await dkimSign(content, { ...timing, signatureData: [{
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
  const google = { signingDomain: "example-org.20260707.gappssmtp.com", selector: "20260707" };
  const workspace = await sign(google);
  for (const raw of [
    await sign({ ...google, maxBodyLength: 3 }),
    await sign({ ...google, headerList: "From:To" }),
    await sign({ ...google, headerList: "From:Subject" }),
    await sign(google, message, { signTime: new Date(Date.now() - 7200000), expires: new Date(Date.now() - 3600000) }),
    Buffer.concat([workspace, Buffer.from("extra")]),
    Buffer.concat([Buffer.from("From: member@example.org\r\n"), workspace]),
    Buffer.concat([Buffer.from("References: <other@example.org>\r\n"), workspace]),
  ]) assert.equal(await hasAlignedDkim(raw, from, resolver), false);

  for (const [domain, signer] of [
    ["example.org", "other-org.20260707.gappssmtp.com"],
    ["example.org", "example-org.2026070.gappssmtp.com"],
    ["example.org", "example-org.20260707.gappssmtp.com.example.net"],
    ["example.org", "example.onmicrosoft.com"],
    ["mail.example.org", "mail-example-org.20260707.gappssmtp.com"],
    ["mail-example.org", "mail-example-org.20260707.gappssmtp.com"],
    ["example.co.uk", "example-co-uk.20260707.gappssmtp.com"],
    ["example-co.uk", "example-co-uk.20260707.gappssmtp.com"],
  ] as const) {
    const sender = "member@" + domain;
    const raw = await sign({ ...google, signingDomain: signer }, message.replace(from, sender));
    assert.equal(await hasAlignedDkim(raw, sender, resolver), false, domain + " via " + signer);
  }
  assert.ok(await hasAlignedDkim(workspace, from, resolver), "matching Google Workspace signature");

  mock.method(resolver, "resolveTxt", async () => { throw Object.assign(new Error(), { code: "ETIMEOUT" }); });
  assert.equal(await hasAlignedDkim(signed, from, resolver), false);
});
