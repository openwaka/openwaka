import { createHmac } from "node:crypto";
import { id, type Case } from "./fixture";

export async function linq(f: Case, chat: string, handle: string, text: string, group = false, line = process.env.LINQ_PHONE_NUMBER) {
  const now = new Date().toISOString(), key = "msg_" + id(), at = Math.floor(Date.now() / 1000).toString();
  const body = JSON.stringify({ api_version: "v3", event_type: "message.received", event_id: id(), created_at: now,
    data: { id: id(), direction: "inbound", service: "iMessage", sent_at: now,
      chat: { id: chat, is_group: group, owner_handle: { id: id(), handle: line, is_me: true, service: "iMessage" } },
      sender_handle: { id: id(), handle: handle, is_me: false, service: "iMessage" },
      parts: [{ type: "text", value: text }] } });
  const signature = createHmac("sha256", Buffer.from(process.env.LINQ_WEBHOOK_SECRET!.slice(6), "base64"))
    .update([key, at, body].join(".")).digest("base64");
  const status = await f.webhook("imessage", body, { "webhook-id": key, "webhook-timestamp": at, "webhook-signature": "v1," + signature });
  if (status !== 200) throw new Error("Linq intake " + status);
}
