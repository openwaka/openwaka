import {
  eligibleDay, estimate, evidenceFor, postIdentity, proofLimit, recordingLimit, validRecordingLink, submissionHandle, type CreatorAccount, type Platform,
} from "@/components/landing/creator-program/post";

export type CreatorSubmission = {
  userId: string;
  email: string;
  workspace: CreatorAccount["workspaces"][number];
  post: { platform: Platform; key: string; url: string };
  count: number;
  credits: number;
  proof?: File;
  recording?: string;
  handle: string;
  published: string;
  older: boolean;
  ads: boolean;
};

type Dependencies = {
  origin: string;
  account: (request: Request) => Promise<CreatorAccount | null>;
  save?: (data: CreatorSubmission) => Promise<{ receipt: string } | null>;
};

function reply(status: number, body: object) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store", Vary: "Cookie" } });
}

async function validImage(file: File) {
  if (file.size < 12 || file.size > proofLimit) return false;
  const head = Buffer.from(await file.slice(0, 12).arrayBuffer());
  if (file.type === "image/png") return head.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
  if (file.type === "image/jpeg") return head.subarray(0, 3).toString("hex") === "ffd8ff";
  return false;
}

async function validRecording(file: File) {
  if (file.size < 24 || file.size > recordingLimit || file.type !== "video/mp4") return false;
  const head = Buffer.from(await file.slice(0, 16).arrayBuffer());
  const size = head.readUInt32BE(0);
  return size >= 16 && size <= file.size && head.toString("ascii", 4, 8) === "ftyp" &&
    /^(isom|iso[2-9]|mp4[12]|avc1|M4V )$/.test(head.toString("ascii", 8, 12));
}

async function readForm(request: Request) {
  const limit = recordingLimit + 16_384;
  const type = request.headers.get("content-type");
  if (!request.body || !type?.startsWith("multipart/form-data;") ||
    Number(request.headers.get("content-length")) > limit) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    return await new Response(Buffer.concat(chunks), { headers: { "content-type": type } }).formData();
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

/** Resolve the session and membership again after any account changes in other tabs. */
export async function creatorRequest(request: Request, deps: Dependencies) {
  if (request.method === "POST" && (request.headers.get("origin") !== deps.origin ||
    request.headers.get("x-waka-creator") !== "1")) return reply(403, { error: "origin" });
  try {
    const account = await deps.account(request);
    if (!account) return reply(401, { error: "login" });
    if (request.method === "GET") return reply(200, account);
    if (request.method !== "POST") return reply(405, { error: "method" });
    if (!deps.save) return reply(503, { error: "closed" });
    const form = await readForm(request);
    if (!form) return reply(400, { error: "invalid" });
    const workspace = account.workspaces.find(item => item.id === form.get("workspace"));
    if (!workspace || account.userId !== form.get("expectedUser")) return reply(403, { error: "identity" });
    const url = form.get("url");
    const raw = form.get("count");
    const post = typeof url === "string" && url.length <= 600 ? postIdentity(url) : null;
    const result = post && typeof raw === "string" ? estimate(post.platform, raw) : null;
    const username = form.get("handle");
    const handle = post && typeof username === "string" ? submissionHandle(username, post.url) : null;
    const published = form.get("published");
    const offset = form.get("offset");
    if (!post || post.platform !== form.get("platform") || !result?.credits || !handle ||
      typeof offset !== "string" || !/^-?\d{1,3}$/.test(offset) ||
      typeof published !== "string" || !eligibleDay(published, Date.now(), Number(offset)) ||
      form.get("eligible") !== "yes" || form.get("owner") !== "yes" || form.get("older") !== "yes") {
      return reply(400, { error: "invalid" });
    }
    const proof = form.get("proof");
    const recording = form.get("recording");
    const evidence = evidenceFor(post.platform, Number(raw));
    if (typeof proof === "string" || form.getAll("proof").length > 1 || form.getAll("recording").length > 1) {
      return reply(400, { error: "evidence" });
    }
    if (evidence === "recording") {
      if (proof ? recording !== null || !(await validRecording(proof)) :
        typeof recording !== "string" || !validRecordingLink(recording)) return reply(400, { error: "recording" });
    } else if (recording !== null || (proof ? !(await validImage(proof)) : evidence === "screenshot")) {
      return reply(400, { error: "image" });
    }
    const saved = await deps.save({
      userId: account.userId, email: account.email, workspace,
      handle, published, older: form.get("older") === "yes", ads: form.get("ads") === "yes",
      post, count: Number(raw), credits: result.credits, proof: proof ?? undefined,
      ...(typeof recording === "string" ? { recording } : {}),
    });
    return saved ? reply(201, saved) : reply(409, { error: "duplicate" });
  } catch {
    // Do not log form fields, session data, upstream errors or credentials.
    return reply(503, { error: "unavailable" });
  }
}
