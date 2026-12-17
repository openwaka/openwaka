import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { localBlobDir, localDatabase, localEnvFromExample, webPort } from "./dev-all.mjs";
import { localGatewayHint } from "./local-gateway.mjs";

describe("dev-all", () => {
  it("explains how to enable local AI replies only when both Gateway credentials are missing", () => {
    const hint = localGatewayHint({ AI_GATEWAY_API_KEY: "  ", VERCEL_OIDC_TOKEN: "" }, "dev");
    assert.match(hint, /AI_GATEWAY_API_KEY in the repository-root \.env/);
    assert.match(hint, /restart pnpm dev:all/);
    assert.equal(localGatewayHint({ AI_GATEWAY_API_KEY: "test-key" }, "dev"), undefined);
    assert.equal(localGatewayHint({ AI_GATEWAY_API_KEY: "", VERCEL_OIDC_TOKEN: "test-token" }, "dev"), undefined);
  });

  it("fills only the empty auth secret", () => {
    const example = "BETTER_AUTH_SECRET=\nCHANNEL_SECRET_KEY=\n";
    let n = 0;
    const env = localEnvFromExample(example, () => `s${++n}`);
    assert.equal(env, "BETTER_AUTH_SECRET=s1\nCHANNEL_SECRET_KEY=\n");
  });

  it("looks for the Postgres only for a database on this machine", () => {
    assert.deepEqual(localDatabase("postgresql://waka:waka@localhost:5432/waka"), { user: "waka", database: "waka" });
    assert.deepEqual(localDatabase("postgresql://waka:waka@127.0.0.1/dev_db?schema=public"), { user: "waka", database: "dev_db" });
    assert.equal(localDatabase("postgresql://u:p@ep-x.neon.tech/neondb?sslmode=require"), null);
    assert.equal(localDatabase("postgresql://waka:waka@localhost:5433/waka"), null);
    assert.equal(localDatabase(undefined), null);
  });

  it("defaults workspace storage to .data/blobs only when no bucket or directory is set", () => {
    assert.match(localBlobDir({}), /\/\.data\/blobs$/);
    assert.match(localBlobDir({ S3_BUCKET_NAME: " ", WAKA_LOCAL_BLOB_DIR: "" }), /\/\.data\/blobs$/);
    assert.equal(localBlobDir({ S3_BUCKET_NAME: "dev-bucket" }), undefined);
    assert.equal(localBlobDir({ WAKA_S3_BUCKET_NAME: "dev-bucket" }), undefined);
    assert.equal(localBlobDir({ WAKA_LOCAL_BLOB_DIR: "/tmp/blobs" }), undefined);
  });

  it("serves web on PORT, else the BETTER_AUTH_URL port, else 3000", () => {
    assert.equal(webPort({ PORT: "3020", BETTER_AUTH_URL: "http://localhost:3000" }), "3020");
    assert.equal(webPort({ BETTER_AUTH_URL: "http://127.0.0.1:3021" }), "3021");
    assert.equal(webPort({ BETTER_AUTH_URL: "https://example-app.vercel.app" }), "3000");
    assert.equal(webPort({}), "3000");
  });
});
