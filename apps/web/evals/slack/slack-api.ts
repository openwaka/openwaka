import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { blockErrors, record, visibleText, type Fields } from "./assertions";

export function id(prefix: string) {
  return prefix + "0" + randomUUID().replaceAll("-", "").slice(0, 9).toUpperCase();
}
export const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
export type Message = Fields & { channel: string; ts: string; text: string; user: string; thread_ts?: string };
export type Call = { op: string; fields: Fields; ok?: boolean; error?: string; status?: number };
type FileInfo = Fields & { id: string; channels: string[]; name: string; mimetype: string; size: number };
type Fault = { error: string; status?: number; retryAfter?: number };
const names = { alice: "Alice Chen", bob: "Bob Rivera", carol: "Carol Patel", dave: "Dave Kim",
  guest: "Eve Lane", priya: "Priya Shah", partner: "Sam Lee", bot: "Setall", deleted: "Former Member",
  stranger: "Visitor", app: "Calendar App", other: "Paper Bot" };
export type Actor = keyof typeof names;

export class SlackApi {
  readonly team = id("T");
  readonly external = id("T");
  readonly app = id("A");
  readonly token = "xoxb-eval-" + randomUUID();
  readonly users = Object.fromEntries(Object.keys(names).map(key => [key, id("U")])) as Record<Actor, string>;
  readonly rooms = { room: id("C"), private: id("C"), guest: id("C"), connect: id("C"), dm: id("D"), group: id("G") };
  readonly profiles = new Map<string, Fields>();
  readonly channels = new Map<string, Fields>();
  readonly messages: Message[] = [];
  readonly ephemeral: Message[] = [];
  readonly accepted: Message[] = [];
  readonly calls: Call[] = [];
  readonly callbacks = new Map<string, Message>();
  readonly downloads: { id: string; hash: string }[] = [];
  readonly rosters = new Map<string, string[]>();
  readonly files = new Map<string, { info: FileInfo; bytes: Buffer }>();
  readonly downloadResponses = new Map<string, { status?: number; location?: string; type?: string; length?: number }>();
  readonly faults = new Map<string, Fault[]>();
  readonly errors: string[] = [];
  afterStore?: (message: Message) => Promise<void>;
  cursor?: (op: string) => string | undefined;
  before?: (op: string, fields: Fields) => Promise<void>;
  private clock = 0;
  private historical = 0;

  constructor(readonly origin: string) {
    for (const [key, user] of Object.entries(this.users)) {
      const name = names[key as Actor], external = key === "priya" || key === "partner";
      this.profiles.set(user, { id: user, name: key, real_name: name, team_id: external ? this.external : this.team,
        deleted: key === "deleted", is_bot: key === "bot" || key === "other", is_app_user: key === "app",
        is_external: external, is_stranger: key === "stranger", is_restricted: key === "guest", is_ultra_restricted: false,
        profile: { display_name: name.split(" ")[0], real_name: name, email: key === "dave" ? undefined : this.email(key) } });
    }
    for (const [key, channel] of Object.entries(this.rooms)) {
      const direct = key === "dm", shared = key === "connect", group = key === "group";
      this.channels.set(channel, { id: channel, name: key, is_member: true, is_archived: false,
        is_channel: !direct && !group, is_private: key === "private" || group || direct, is_im: direct, is_mpim: group,
        is_shared: shared, is_ext_shared: shared, is_pending_ext_shared: false,
        ...(direct && { user: this.users.alice }) });
    }
  }

  email(key: string) { return key + "+" + this.team.toLowerCase() + "@example.test"; }
  ts(ageMs = 0) {
    const time = Date.now() - ageMs;
    const micros = ageMs ? time * 1000 + this.historical++ % 1000 : this.clock = Math.max(this.clock + 1, time * 1000);
    return (micros / 1e6).toFixed(6);
  }
  dm(user: string) {
    for (const [channel, meta] of this.channels) if (meta.user === user) return channel;
    const channel = id("D");
    this.channels.set(channel, { ...this.channels.get(this.rooms.dm), id: channel, user });
    return channel;
  }
  file(channel: string, name: string, mimetype: string, bytes: Buffer) {
    const file = id("F");
    const info: FileInfo = { id: file, channels: [channel], name, title: name, mimetype, size: bytes.length,
      url_private: "https://files.slack.com/files-pri/" + file, is_external: false, mode: "hosted" };
    this.files.set(file, { info, bytes });
    return info;
  }
  ownsPath(path: string) { return path.startsWith("/upload/" + this.team + "/") || this.callbacks.has(path); }
  ownsPrompt(prompt: string) { return Object.values(this.users).some(user => prompt.includes(user)); }
  count(op: string) { return this.calls.filter(call => call.op === op).length; }

  async handle(req: IncomingMessage, res: ServerResponse, url: URL, bytes: Buffer) {
    const path = url.pathname, file = this.files.get(path.split("/").at(-1)!);
    const op = path.startsWith("/files-pri/") ? "download" : path.startsWith("/upload/") ? "upload" :
      path.startsWith("/callback/") ? "callback" : path.slice(5);
    const type = req.headers["content-type"] ?? "";
    const fields: Fields = op === "upload" || type.includes("multipart/") ? {} : type.includes("json") ? JSON.parse(bytes.toString()) :
      Object.fromEntries([...url.searchParams, ...new URLSearchParams(bytes.toString())]);
    for (const key of ["blocks", "attachments", "files", "chunks"]) {
      if (typeof fields[key] === "string") fields[key] = JSON.parse(fields[key]);
    }
    const call: Call = { op, fields };
    this.calls.push(call);
    const reply = (out: Fields, status = 200) => {
      call.ok = out.ok === true;
      call.status = status;
      if (out.error) call.error = String(out.error);
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(out));
    };
    const ok = (out: Fields = {}) => reply({ ok: true, ...out });
    const fail = (error: string) => reply({ ok: false, error });
    await this.before?.(op, fields);
    const fault = this.faults.get(op)?.shift();
    if (fault) {
      if (fault.retryAfter) res.setHeader("retry-after", String(fault.retryAfter));
      return reply({ ok: false, error: fault.error }, fault.status);
    }
    const user = String(fields.user ?? ""), target = String(fields.channel ?? fields.channel_id ?? "");
    const channel = this.profiles.has(target) ? this.dm(target) : target;
    const meta = this.channels.get(channel);
    const limit = Number(fields.limit || 100), offset = Number(fields.cursor || 0);
    const page = (values: unknown[], key: string) => ok({ [key]: values.slice(offset, offset + limit),
      has_more: offset + limit < values.length, response_metadata: { next_cursor: this.cursor?.(op) ?? (offset + limit < values.length ? String(offset + limit) : "") } });
    switch (op) {
      case "auth.test": return ok({ team_id: this.team, user_id: this.users.bot, url: "https://example.slack.com/" });
      case "users.info": return this.profiles.has(user) ? ok({ user: this.profiles.get(user) }) : fail("user_not_found");
      case "users.lookupByEmail": {
        const profile = [...this.profiles.values()].find(p => record(p.profile).email === String(fields.email).toLowerCase());
        return profile ? ok({ user: profile }) : fail("users_not_found");
      }
      case "users.list": return page([...this.profiles.values()], "members");
      case "conversations.list":
      case "users.conversations": return page([...this.channels.values()].filter(c => !c.is_im), "channels");
      case "conversations.info": return meta ? ok({ channel: meta }) : fail("channel_not_found");
      case "conversations.join":
        if (!meta) return fail("channel_not_found");
        meta.is_member = true;
        return ok({ channel: meta });
      case "conversations.open": return ok({ channel: { id: this.dm(String(fields.users)) } });
      case "conversations.members": return page(this.rosters.get(channel) ?? [this.users.alice, this.users.bob, this.users.bot,
        ...(channel === this.rooms.guest ? [this.users.guest] : channel === this.rooms.connect ? [this.users.priya] : [])], "members");
      case "conversations.history":
      case "conversations.replies": {
        const thread = op === "conversations.replies";
        const inclusive = ["true", "1"].includes(String(fields.inclusive));
        const matches = this.messages.filter(m => m.channel === channel && (thread ? (m.thread_ts ?? m.ts) === fields.ts : !m.thread_ts)
          && (!fields.latest || m.ts < String(fields.latest) || inclusive && m.ts === fields.latest)
          && (!fields.oldest || m.ts > String(fields.oldest) || inclusive && m.ts === fields.oldest));
        return page(matches.sort((a, b) => a.ts.localeCompare(b.ts) * (thread ? 1 : -1)).map(m => ({
          ...m, type: "message", reply_count: this.messages.filter(other => other.channel === channel && other.thread_ts === m.ts).length,
        })), "messages");
      }
      case "files.delete": {
        const id = String(fields.file);
        if (!this.files.delete(id)) return fail("file_not_found");
        for (const m of this.messages.slice()) {
          if (Array.isArray(m.files) && m.files.some(item => item.id === id)) this.messages.splice(this.messages.indexOf(m), 1);
        }
        return ok();
      }
      case "files.info": {
        const item = this.files.get(String(fields.file));
        return item ? ok({ file: item.info }) : fail("file_not_found");
      }
      case "download":
        if (!file) return reply({ ok: false }, 404);
        this.downloads.push({ id: file.info.id, hash: digest(file.bytes) });
        call.ok = true;
        call.status = 200;
        {
          const variant = this.downloadResponses.get(file.info.id);
          call.status = variant?.status ?? 200;
          if (variant?.location) res.setHeader("location", variant.location);
          if (variant?.length) res.setHeader("content-length", variant.length);
          // Slack serves composer audio clips as MP4 video despite the event's audio/mp4 label.
          const downloadType = file.info.subtype === "slack_audio" ? "video/mp4" : file.info.mimetype;
          res.writeHead(call.status, { "content-type": variant?.type ?? downloadType });
          if (variant?.length === 0) res.write(file.bytes.subarray(0, 1));
          res.end(variant?.length === 0 ? file.bytes.subarray(1) : file.bytes);
        }
        return;
      case "files.upload": {
        const form = await new Response(new Uint8Array(bytes), { headers: { "content-type": type } }).formData();
        const part = form.get("file") ?? form.get("content");
        const dest = String(form.get("channels") ?? form.get("channel_id"));
        const info = this.file(dest, String(form.get("filename")), "text/markdown",
          part instanceof Blob ? Buffer.from(await part.arrayBuffer()) : Buffer.from(String(part)));
        this.store({ files: [info], thread_ts: form.get("thread_ts"), text: form.get("initial_comment") ?? "" }, dest);
        return ok({ file: info });
      }
      case "files.getUploadURLExternal": {
        const staged = this.file("", String(fields.filename), "application/octet-stream", Buffer.alloc(0));
        staged.channels = [];
        return ok({ file_id: staged.id, upload_url: this.origin + "/upload/" + this.team + "/" + staged.id });
      }
      case "upload": {
        if (!file) return fail("file_not_found");
        const form = type.includes("multipart/") ? await new Response(new Uint8Array(bytes), { headers: { "content-type": type } }).formData() : null;
        const part = form?.get("body") ?? form?.get("file");
        file.bytes = part instanceof Blob ? Buffer.from(await part.arrayBuffer()) : bytes;
        file.info.size = file.bytes.length;
        return ok();
      }
      case "files.completeUploadExternal": {
        const files = Array.isArray(fields.files) ? fields.files.map(row => this.files.get(row.id)?.info) : [];
        if (!files.length || files.some(item => !item?.size)) return fail("invalid_files");
        for (const item of files) if (item && channel) item.channels = [channel];
        if (channel) this.store({ ...fields, files, text: fields.initial_comment ?? "" }, channel);
        return ok({ files });
      }
      case "chat.getPermalink": return ok({ permalink: "https://paper-kite.example.test/archives/" + channel + "/p" + fields.message_ts });
      case "callback": {
        const msg = this.callbacks.get(path);
        if (!msg) return fail("message_not_found");
        if (fields.replace_original) {
          if (blockErrors(fields).length) return fail("invalid_blocks");
          Object.assign(msg, { blocks: [], ...fields });
        }
        return ok();
      }
      case "agents.sessions.rename": case "agents.sessions.setStatus": case "assistant.threads.setStatus":
      case "views.open": case "views.update": return ok({ view: { id: fields.view_id ?? "V" + this.calls.length } });
      case "assistant.threads.setTitle": case "reactions.add": case "reactions.remove": return ok();
      case "chat.delete": case "chat.postMessage": case "chat.postEphemeral": case "chat.update":
      case "chat.startStream": case "chat.appendStream": case "chat.stopStream": {
        if (!meta) return fail("channel_not_found");
        if (fields.blocks !== undefined || op.startsWith("chat.post")) {
          const invalid = blockErrors(fields);
          if (invalid.length) return fail("invalid_blocks");
        }
        let msg = this.messages.find(m => m.channel === channel && m.ts === fields.ts);
        if (op.startsWith("chat.post") || op === "chat.startStream") {
          msg = this.store(fields, channel, op === "chat.postEphemeral");
          await this.afterStore?.(msg);
        } else {
          if (!msg) return fail("message_not_found");
          if (op === "chat.delete") this.messages.splice(this.messages.indexOf(msg), 1);
          else if (op === "chat.update") {
            Object.assign(msg, { blocks: [], ...fields });
            await this.afterStore?.(msg);
          }
          else msg.text += String(fields.markdown_text ?? visibleText(fields.chunks));
        }
        return ok({ channel, ts: msg.ts, message_ts: msg.ts, message: msg });
      }
      default: this.errors.push("Unexpected Slack method " + op); return fail("unknown_method");
    }
  }

  private store(fields: Fields, channel: string, ephemeral = false) {
    const msg: Message = { ...fields, channel, text: String(fields.text ?? fields.markdown_text ?? visibleText(fields.chunks)),
      ts: this.ts(), user: this.users.bot, app_id: this.app, bot_id: this.users.bot };
    delete msg.markdown_text;
    delete msg.chunks;
    (ephemeral ? this.ephemeral : this.messages).push(msg);
    this.accepted.push(msg);
    return msg;
  }
}
