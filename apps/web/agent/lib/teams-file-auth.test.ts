import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { constants, createHash, randomUUID, verify, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { test } from "node:test";
import { teamsFileRequest } from "./teams-file-auth";

const host = "contoso-my.sharepoint.com";
const file = `https://${host}/download?tempauth=fake&file=a%2Fb`;
const init = { method: "GET", signal: new AbortController().signal } as const;
const tenant = randomUUID();
function unexpectedRequest(): never { throw new Error("Unexpected outbound request"); }

test("certificate signs a short Entra assertion for the bot and the exact SharePoint resource", async t => {
  t.mock.method(https, "request", unexpectedRequest);
  const dir = mkdtempSync(join(tmpdir(), "teams-file-cert-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=file-test", "-keyout", join(dir, "key"), "-out", join(dir, "cert")], { stdio: "ignore" });
  const app = randomUUID();
  const cert = readFileSync(join(dir, "cert"), "utf8");
  t.mock.property(process, "env", { NODE_ENV: "test", TEAMS_APP_ID: app, TEAMS_FILE_CERTIFICATE: cert,
    TEAMS_FILE_PRIVATE_KEY: readFileSync(join(dir, "key"), "utf8") });
  const endpoint = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`;
  const certificate = new X509Certificate(cert);
  let tokens = 0;
  let files = 0;
  let fileStatus = 200;
  let tokenStatus = 200;
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    assert.equal(options.signal, init.signal);
    if (url === endpoint) {
      tokens++;
      assert.equal(options.method, "POST");
      if (tokenStatus !== 200) return new Response("private error", { status: tokenStatus });
      const form = options.body as URLSearchParams;
      assert.equal(form.get("client_id"), app);
      assert.equal(form.get("scope"), `https://${host}/.default`);
      assert.equal(form.has("client_secret"), false);
      assert.equal(form.get("grant_type"), "client_credentials");
      assert.equal(form.get("client_assertion_type"), "urn:ietf:params:oauth:client-assertion-type:jwt-bearer");
      const [protectedHeader, claims, signature] = form.get("client_assertion")!.split(".");
      const header = JSON.parse(Buffer.from(protectedHeader, "base64url").toString());
      assert.deepEqual(header, { alg: "PS256", typ: "JWT",
        "x5t#S256": createHash("sha256").update(certificate.raw).digest("base64url") });
      const jwt = JSON.parse(Buffer.from(claims, "base64url").toString());
      assert.equal(jwt.iss, app);
      assert.equal(jwt.sub, app);
      assert.equal(jwt.aud, endpoint);
      assert.equal(jwt.exp - jwt.nbf, 300);
      assert.ok(Math.abs(jwt.iat - Date.now() / 1000) < 5);
      assert.ok(jwt.jti);
      assert.ok(verify("sha256", Buffer.from(protectedHeader + "." + claims), {
        key: certificate.publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32,
      }, Buffer.from(signature, "base64url")));
      return Response.json({ access_token: "test-token", expires_in: 3600 });
    }
    files++;
    assert.equal(url, file);
    const headers = new Headers(options.headers);
    assert.equal(headers.get("authorization"), tokenStatus === 200 ? "Bearer test-token" : null);
    assert.equal(headers.get("host"), null);
    if (options.method === "PUT") {
      assert.equal(headers.get("content-range"), "bytes 0-0/1");
      assert.deepEqual(options.body, Uint8Array.of(35));
    }
    return new Response("file", { status: fileStatus, headers: { location: file, "content-type": "text/plain" } });
  });
  const result = await teamsFileRequest(file, tenant, init);
  assert.equal(await result.text(), "file");
  assert.equal(result.headers.get("location"), null);
  assert.equal(result.headers.get("content-type"), "text/plain");
  await teamsFileRequest(file, tenant, { ...init, method: "PUT", body: Uint8Array.of(35),
    headers: { "content-range": "bytes 0-0/1", Authorization: "caller", Host: "example.test" } });
  for (fileStatus of [401, 403]) {
    const response = await teamsFileRequest(file, tenant, init);
    assert.equal(response.status, fileStatus);
    assert.equal(response.body, null);
  }
  fileStatus = 302;
  await assert.rejects(teamsFileRequest(file, tenant, init), /^Error: Teams file request failed$/);
  fileStatus = 200;
  tokenStatus = 400; // Entra cannot issue a token in a tenant without the bot service principal.
  let now = Date.UTC(2027, 2, 1) - 1;
  t.mock.method(Date, "now", () => now);
  assert.equal(await (await teamsFileRequest(file, tenant, init)).text(), "file");
  const failure = /^Error: Teams file authentication failed$/;
  await assert.rejects(teamsFileRequest(`https://${host}/unsigned`, tenant, init), failure);
  const put = { ...init, method: "PUT", body: Uint8Array.of(35),
    headers: { "content-range": "bytes 0-0/1", Authorization: "caller" } } as const;
  assert.equal((await teamsFileRequest(file, tenant, put)).status, 200);
  await assert.rejects(teamsFileRequest(`https://${host}/unsigned`, tenant, put), failure);
  now++;
  await assert.rejects(teamsFileRequest(file, tenant, init), failure);
  await assert.rejects(teamsFileRequest(file, tenant, put), failure);
  assert.equal(tokens, 11);
  assert.equal(files, 7);
});

test("temporary signed GET ends at midnight UTC and drops caller credentials", async t => {
  t.mock.property(process, "env", { NODE_ENV: "test" });
  t.mock.method(https, "request", unexpectedRequest);
  let now = Date.UTC(2027, 2, 1) - 1;
  t.mock.method(Date, "now", () => now);
  const signed = file.replace("tempauth", "TEMPAuth");
  const fetch = t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, signed);
    assert.equal(options.redirect, "error");
    assert.equal(options.signal, init.signal);
    assert.equal(options.credentials, "omit");
    assert.deepEqual([...new Headers(options.headers)], []);
    return new Response("ok");
  });
  assert.equal(await (await teamsFileRequest(signed, tenant, { ...init, headers: {
    Authorization: "caller", Cookie: "caller", Host: "example.test", "Proxy-Authorization": "caller",
  } })).text(), "ok");
  for (const url of [`https://${host}/file`, `https://${host}/file?tempauth=`, `https://${host}/file?tempauth=%20`]) {
    await assert.rejects(teamsFileRequest(url, tenant, init), /credential unavailable/);
  }
  await assert.rejects(teamsFileRequest(signed, tenant, { ...init, method: "PUT" }), /credential unavailable/);
  now++;
  await assert.rejects(teamsFileRequest(signed, tenant, init), /credential unavailable/);
  assert.equal(fetch.mock.callCount(), 1);
});

test("contact neither endpoint for untrusted authorities or tenants", async t => {
  const fetch = t.mock.method(globalThis, "fetch", unexpectedRequest);
  const raw = t.mock.method(https, "request", unexpectedRequest);
  for (const url of [
    "https://graph.microsoft.com/file", "https://sharepoint.com/file", "https://contoso.sharepoint.com.evil.test/file",
    "https://evilsharepoint.com/file", "https://evil.test@contoso.sharepoint.com/file", "https://@contoso.sharepoint.com/file",
    "https://contoso.sharepoint.com:443/file", "https://contoso.sharepoint.com:999/file",
    "https://%63ontoso.sharepoint.com/file", "https://contoso.sharepoint.com./file",
    "http://contoso.sharepoint.com/file", file + "#", file + "\n", file + "\\",
  ]) await assert.rejects(teamsFileRequest(url, tenant, init), /^Error: Invalid Teams file URL$/);
  await assert.rejects(teamsFileRequest(file, "../common", init), /Invalid Teams file tenant/);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(raw.mock.callCount(), 0);
});

test("send a signed query containing a literal apostrophe byte for byte", async t => {
  t.mock.property(process, "env", { NODE_ENV: "test" });
  t.mock.method(Date, "now", () => Date.UTC(2027, 1, 1));
  t.mock.method(globalThis, "fetch", unexpectedRequest);
  const path = "/download?name=a'b%2f&tempauth=fake";
  const raw = t.mock.method(https, "request", (options: https.RequestOptions, callback: (response: IncomingMessage) => void) => {
    assert.equal(options.hostname, host);
    assert.equal(options.path, path);
    assert.deepEqual(options.headers, {});
    assert.equal(options.signal, init.signal);
    const req = new Writable({ write(_chunk, _encoding, done) { done(); } });
    req.once("finish", () => {
      const stream = Object.assign(Readable.from([Buffer.from("raw")]), { statusCode: 200, headers: {} });
      callback(stream as unknown as IncomingMessage);
    });
    return req;
  });
  const response = await teamsFileRequest(`https://${host}${path}`, tenant, init);
  assert.equal(await response.text(), "raw");
  assert.equal(raw.mock.callCount(), 1);
});
