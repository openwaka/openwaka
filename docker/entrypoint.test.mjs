import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { readS3IntegrationEnv } from "../packages/db/src/s3-env.ts";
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

  it("replaces an empty secret that an interrupted first start left behind", () => {
    const dir = join(tempDir(), "secrets");
    mkdirSync(dir);
    writeFileSync(join(dir, "auth-secret"), "", { mode: 0o444 });
    writeFileSync(join(dir, "postgres-password.tmp"), "half", { mode: 0o444 });
    assert.deepEqual(ensureSecrets(dir), Object.keys(STACK_SECRETS));
    assert.deepEqual(readdirSync(dir).sort(), Object.keys(STACK_SECRETS).sort());
    for (const name of Object.keys(STACK_SECRETS)) assert.ok(readFileSync(join(dir, name), "utf8").length >= 20, name);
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

  it("never pairs the bundled database with an external migration target", () => {
    const dir = tempDir();
    ensureSecrets(dir);
    // migrate.mjs prefers DATABASE_URL_UNPOOLED: with the bundled URL beside it, migrations and the app would split.
    const direct = { DATABASE_URL_UNPOOLED: "postgresql://u:p@db.example.com/waka" };
    assert.equal("DATABASE_URL" in stackEnv(direct, dir), false);
    const [problem, ...rest] = unsupportedSettings(direct);
    assert.match(problem, /DATABASE_URL_UNPOOLED is set without DATABASE_URL/);
    assert.deepEqual(rest, []);
    assert.deepEqual(unsupportedSettings({ ...direct, DATABASE_URL: "postgresql://u:p@pooler.example.com/waka" }), []);
  });

  it("offers the bundled storage only when the app would read it", () => {
    const dir = tempDir();
    ensureSecrets(dir);
    const settings = [
      {},
      { AWS_REGION: "eu-west-1" },
      { S3_BUCKET_NAME: "my-bucket" },
      { WAKA_S3_BUCKET_NAME: "team-bucket" },
      { WAKA_AWS_REGION: "us-east-1" },
      { WAKA_AWS_ROLE_ARN: "arn:aws:iam::123456789012:role/waka" },
      { WAKA_LOCAL_BLOB_DIR: "/data/blobs" },
    ];
    const bundled = [];
    for (const env of settings) {
      const filled = stackEnv(env, dir);
      if (!("S3_BUCKET_NAME" in filled)) continue;
      bundled.push(env);
      // The app selects its bucket with readS3IntegrationEnv: it must land on the one the stack just set.
      assert.equal(readS3IntegrationEnv({ ...env, ...filled }).WAKA_S3_BUCKET_NAME, "waka", JSON.stringify(env));
    }
    assert.deepEqual(bundled, [{}, { AWS_REGION: "eu-west-1" }]);
  });

  it("refuses email sign-in codes, which cannot pass the bot check outside Vercel", () => {
    assert.deepEqual(unsupportedSettings({}), []);
    assert.deepEqual(unsupportedSettings({ RESEND_API_KEY: " " }), []);
    const [problem, ...rest] = unsupportedSettings({ RESEND_API_KEY: "re_test" });
    assert.match(problem, /RESEND_API_KEY.*Remove it from docker\/\.env/);
    assert.deepEqual(rest, []);
  });

  it("refuses an incomplete model endpoint, or one with billing, without printing a value", () => {
    const endpoint = { WAKA_MODEL_BASE_URL: "https://llm.example.com/v1", WAKA_MODEL: "m", WAKA_MODEL_CONTEXT_TOKENS: "128000" };
    assert.deepEqual(unsupportedSettings(endpoint), []);
    assert.deepEqual(unsupportedSettings({ WAKA_BILLING: "1" }), []);
    const [billing, ...none] = unsupportedSettings({ ...endpoint, WAKA_BILLING: "1" });
    assert.match(billing, /WAKA_BILLING=1 cannot be combined with WAKA_MODEL_BASE_URL/);
    assert.deepEqual(none, []);
    const [incomplete] = unsupportedSettings({ ...endpoint, WAKA_MODEL: "", WAKA_MODEL_API_KEY: "sk-secret" });
    assert.match(incomplete, /WAKA_MODEL is required/);
    assert.doesNotMatch(unsupportedSettings({ ...endpoint, WAKA_MODEL_BASE_URL: "https://user:hunter2@llm.example.com" }).join(), /hunter2/);
  });

  it("changes nothing outside the Compose stack", () => {
    assert.deepEqual(stackEnv({}, undefined), {});
    assert.deepEqual(stackEnv({}, join(tempDir(), "missing")), {});
  });
});
