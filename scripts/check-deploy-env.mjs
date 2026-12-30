#!/usr/bin/env node
// Validate the local or Vercel deployment environment. Only key names are printed.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { readS3IntegrationEnv } from "../packages/db/src/s3-env.ts";
import { envPath, loadRootEnv, root } from "./root-env.mjs";

const { values } = parseArgs({
  options: { file: { type: "string" }, vercel: { type: "boolean" } },
});
const vercel = values.vercel ?? process.env.VERCEL === "1";
const file = values.file ? resolve(values.file) : vercel ? undefined : envPath;
const fromFile = {};
if (file) loadRootEnv(fromFile, file);
const env = { ...process.env, ...fromFile };
const storage = readS3IntegrationEnv(env);
const required = vercel ? ["DATABASE_URL", "DATABASE_URL_UNPOOLED", ...Object.keys(storage)] : ["DATABASE_URL"];
if (vercel) Object.assign(env, storage);
const isSet = (key) => Boolean(env[key]?.trim());
const present = required.filter(isSet);
const missing = required.filter((key) => !isSet(key));
const example = {};
loadRootEnv(example, resolve(root, ".env.example"));
const optional = Object.keys(example).filter((key) => !required.includes(key) && isSet(key));

console.log(`check-deploy-env: ${vercel ? "Vercel" : "local"} (source file=${file && existsSync(file) ? file : "(none)"})`);
console.log(`required present (${present.length}/${required.length}): ${present.join(", ") || "(none)"}`);
if (missing.length) console.log(`required missing: ${missing.join(", ")}`);
if (vercel && Object.keys(storage).some((key) => missing.includes(key))) {
  if (env.AWS_REGION?.trim()) {
    console.log("hint: AWS_REGION is already set (for example by Neon); connect Amazon S3 with Connection Name WAKA to avoid variable name conflicts.");
  }
  console.log("hint: Fix in Vercel Dashboard -> Storage -> open your aws-s3-* store -> Connect Project -> set Connection Name to WAKA -> Redeploy.");
  console.log("hint: Details: https://github.com/setall-ai/openwaka/blob/main/docs/deploy/self-host-on-vercel.md#recover-an-existing-s3-connection");
}
console.log(`optional set: ${optional.join(", ") || "(none)"}`);
console.log(`result: ${missing.length ? "FAIL" : "OK"}`);
process.exitCode = missing.length ? 1 : 0;
