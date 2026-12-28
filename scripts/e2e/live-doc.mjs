import { execFileSync } from "node:child_process";

/** Publishes with the agent's own function. Skips the approval step in chat. */
export function publishLive(t, organizationId, userId, connectionId, html, fields) {
  const { DATABASE_URL, WAKA_LOCAL_BLOB_DIR } = t.stack.env;
  return JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "-e", `
    const { db, docDataConfirmation, publishDoc, LocalDirBlobStore } = require("@waka/db");
    const { actor, connectionId, html, fields } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    (async () => {
      const { id: memberId } = await db.query.member.findFirst({ where: actor }), source = Buffer.from(html);
      const data = [{ name: "orders", memberId, connectionId, customApiId: null, mcpServerId: null, operation: "e2e_shop.list_orders", input: {}, selection: { rows: "orders", fields }, refreshMinutes: 60 }];
      const { doc } = await publishDoc({ actor, blobs: new LocalDirBlobStore(process.env.WAKA_LOCAL_BLOB_DIR), title: "Orders", source, bytes: source, assets: [], sourceFormat: "html", data, confirmData: await docDataConfirmation(null, data, "team", []) });
      console.log(JSON.stringify(doc.id));
    })().finally(() => db.$client.end());
  `], {
    cwd: new URL("../../apps/web/", import.meta.url), env: { PATH: process.env.PATH, DATABASE_URL, WAKA_LOCAL_BLOB_DIR },
    input: JSON.stringify({ actor: { organizationId, userId }, connectionId, html, fields }), encoding: "utf8",
  }));
}
