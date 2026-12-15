import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { STACK_SECRETS, ensureSecrets, stackEnv, unsupportedSettings } from "./entrypoint.mjs";

const dirs = [];
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "waka-docker-"));
  dirs.push(dir);
  return dir;
}
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

describe("docker entrypoint", () => {
  it("creates every secret once and keeps it on later starts", () => {
    const dir = join(tempDir(), "secrets");
    assert.deepEqual(ensureSecrets(dir), Object.keys(STACK_SECRETS));
    const first = Object.fromEntries(readdirSync(dir).map((name) => [name, readFileSync(join(dir, name), "utf8")]));
    assert.deepEqual(Object.keys(first).sort(), Object.keys(STACK_SECRETS).sort());
    for (const [name, value] of Object.entries(first)) {
      assert.ok(value.length >= 20, name);
      // Postgres, the storage server and the app read the files as different users.
      assert.equal(statSync(join(dir, name)).mode & 0o777, 0o444, name);
    }
    assert.match(first["postgres-password"], /^[0-9a-f]+$/);
    assert.deepEqual(ensureSecrets(dir), []);
    for (const [name, value] of Object.entries(first)) assert.equal(readFileSync(join(dir, name), "utf8"), value, name);
  });

  it("generates different secrets for each stack", () => {
    const [a, b] = [tempDir(), tempDir()];
    ensureSecrets(a);
    ensureSecrets(b);
    for (const name of Object.keys(STACK_SECRETS)) {
      assert.notEqual(readFileSync(join(a, name), "utf8"), readFileSync(join(b, name), "utf8"), name);
    }
  });

  it("points the app at the bundled database and storage with the generated secrets", () => {
    const dir = tempDir();
    ensureSecrets(dir, {
      "postgres-password": () => "dbpass",
      "auth-secret": () => "authsecret\n",
      "storage-access-key": () => "access",
      "storage-secret-key": () => "secret",
    });
    assert.deepEqual(stackEnv({}, dir), {
      DATABASE_URL: "postgresql://waka:dbpass@db:5432/waka",
      BETTER_AUTH_SECRET: "authsecret",
      S3_BUCKET_NAME: "waka",
      AWS_REGION: "us-east-1",
      AWS_ACCESS_KEY_ID: "access",
      AWS_SECRET_ACCESS_KEY: "secret",
      WAKA_S3_ENDPOINT: "http://storage:8333",
      WAKA_S3_FORCE_PATH_STYLE: "1",
    });
  });

  it("leaves a database, auth secret or storage connection set in .env alone", () => {
    const dir = tempDir();
    ensureSecrets(dir);
    const external = stackEnv({ DATABASE_URL: "postgresql://u:p@db.example.com/waka", BETTER_AUTH_SECRET: "mine", S3_BUCKET_NAME: "my-bucket" }, dir);
    assert.deepEqual(external, {});
    for (const storage of [{ WAKA_S3_BUCKET_NAME: "team-bucket" }, { WAKA_LOCAL_BLOB_DIR: "/data/blobs" }]) {
      assert.deepEqual(Object.keys(stackEnv(storage, dir)), ["DATABASE_URL", "BETTER_AUTH_SECRET"]);
    }
    // Compose passes an unset .env value as an empty string.
    assert.equal(Object.keys(stackEnv({ DATABASE_URL: "", BETTER_AUTH_SECRET: " ", S3_BUCKET_NAME: "" }, dir)).length, 8);
  });

  it("refuses email sign-in codes, which cannot pass the bot check outside Vercel", () => {
    assert.deepEqual(unsupportedSettings({}), []);
    assert.deepEqual(unsupportedSettings({ RESEND_API_KEY: " " }), []);
    const [problem, ...rest] = unsupportedSettings({ RESEND_API_KEY: "re_test" });
    assert.match(problem, /RESEND_API_KEY.*Remove it from docker\/\.env/);
    assert.deepEqual(rest, []);
  });

  it("changes nothing outside the Compose stack", () => {
    assert.deepEqual(stackEnv({}, undefined), {});
    assert.deepEqual(stackEnv({}, join(tempDir(), "missing")), {});
  });
});
