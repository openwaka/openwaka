import { dkimSign } from "mailauth/lib/dkim/sign";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { it, mock } from "node:test";

import { hasAlignedDkim } from "./email-dkim";

function fixture() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const keyRecord = [["v=DKIM1; k=rsa; p=" + key]];
  const from = "member@example.org";
  const message = `From: Member <${from}>\r\nTo: waka@example.com\r\nSubject: Request\r\n\r\nHello Waka\r\n`;
  async function sign(overrides = {}, content = message, timing = {}) {
    const { signatures } = await dkimSign(content, { ...timing, signatureData: [{
      signingDomain: "example.org", selector: "test", privateKey: privateKey.export({ type: "pkcs8", format: "pem" }), ...overrides,
    }] });
    assert.ok(signatures);
    return Buffer.from(signatures + content);
  }
  return { sign, from, message, keyRecord };
}

it("verifies a whole signed message for exactly one matching From, with bounded DNS", async () => {
  const { sign, from, message, keyRecord } = fixture();
  const resolver = new Resolver();
  const dns = mock.method(resolver, "resolveTxt", async () => keyRecord);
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
  assert.ok(dns.mock.calls.every(call => call.arguments[0]?.includes("._domainkey.")));

  mock.method(resolver, "resolveTxt", async () => { throw Object.assign(new Error(), { code: "ETIMEOUT" }); });
  assert.equal(await hasAlignedDkim(signed, from, resolver), false);
});

it("checks DMARC once only for a valid Workspace signature without an exact match", async t => {
  const { sign, from, message, keyRecord } = fixture();
  const resolver = new Resolver();
  const google = await sign({ signingDomain: "example-org.20260707.gappssmtp.com" });
  const direct = await sign();
  const lookups: string[] = [];
  let policy: () => Promise<string[][]> = async () => [["v=DMARC1; p=reject"]];
  t.mock.method(resolver, "resolveTxt", async (name: string) => {
    if (!name.startsWith("_dmarc.")) return keyRecord;
    lookups.push(name);
    return policy();
  });
  const both = Buffer.concat([google.subarray(0, google.length - Buffer.byteLength(message)), direct]);
  assert.ok(await hasAlignedDkim(direct, from, resolver));
  assert.ok(await hasAlignedDkim(both, from, resolver));
  assert.deepEqual(lookups, []);

  for (const [records, expected] of [
    [["v=DMARC1; p=reject"], false],
    [["v=DMARC1; p=quarantine; pct=10"], false],
    [["v=DMARC1; p=none"], true],
    [[], true],
    [["v=DMARC1; p=none", "v=DMARC1; p=none"], false],
    [["v=DMARC1; p=reject", "v=DMARC1; p=none"], false],
    [["v=DMARC1; p=reject; p=none"], false],
    [["v=DMARC1; p=invalid; rua=mailto:reports@example.org"], false],
    [["v=DMARC1; p=none; broken"], false],
    [["v=DMARC1"], false],
    [["p=none"], false],
    [["not a record"], false],
  ] as const) {
    policy = async () => records.map(value => [value]);
    assert.equal(await hasAlignedDkim(google, from, resolver), expected, records.join(", "));
    assert.deepEqual(lookups.splice(0), ["_dmarc.example.org"]);
  }
  policy = async () => [["v=DMARC1; p = No", "Ne; rua=mailto:reports@example.org;"]];
  assert.ok(await hasAlignedDkim(google, from, resolver));
  for (const code of ["ENOTFOUND", "ENODATA", "ESERVFAIL", "ETIMEOUT", "ECANCELLED"]) {
    policy = async () => { throw Object.assign(new Error(), { code }); };
    assert.equal(await hasAlignedDkim(google, from, resolver), ["ENOTFOUND", "ENODATA"].includes(code), code);
  }
  const cancel = t.mock.method(resolver, "cancel");
  policy = () => new Promise(() => {});
  assert.equal(await hasAlignedDkim(google, from, resolver), false);
  assert.equal(cancel.mock.callCount(), 1);
});
