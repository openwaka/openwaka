import { createHash } from "node:crypto";
import type { CreatorSubmission } from "./creator-program";

export function creatorConfig(env: Record<string, string | undefined> = process.env) {
  const appId = env.WAKA_CREATOR_LARK_APP_ID?.trim();
  const secret = env.WAKA_CREATOR_LARK_APP_SECRET?.trim();
  const base = env.WAKA_CREATOR_LARK_BASE_TOKEN?.trim();
  const table = env.WAKA_CREATOR_LARK_TABLE_ID?.trim();
  if (env.WAKA_CREATOR_ENABLED !== "1" || !appId || !secret || !base || !table) return null;
  return { appId, secret, base, table };
}

type Config = NonNullable<ReturnType<typeof creatorConfig>>;
type LarkResult = {
  code: number;
  tenant_access_token?: string;
  data?: { items?: unknown[]; total?: number; file_token?: string; record?: { record_id?: string } };
};

/** Use a consistent UUID-shaped operation key on retry, independent of workspace and tracking parameters. */
function operationId(key: string) {
  const bytes = createHash("sha256").update(key).digest();
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const h = bytes.subarray(0, 16).toString("hex");
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join("-");
}

export async function saveCreatorPost(config: Config, entry: CreatorSubmission, send = fetch) {
  async function call(path: string, body: FormData | Record<string, unknown>, token?: string) {
    const headers = new Headers();
    if (token) headers.set("Authorization", "Bearer " + token);
    if (!(body instanceof FormData)) headers.set("Content-Type", "application/json");
    const response = await send("https://open.larksuite.com/open-apis/" + path, {
      method: "POST", headers, redirect: "error", cache: "no-store",
      signal: AbortSignal.timeout(9000), body: body instanceof FormData ? body : JSON.stringify(body),
    });
    if (!response.ok) throw new Error("Creator review unavailable");
    const result: LarkResult = await response.json();
    if (result.code !== 0) throw new Error("Creator review declined");
    return result;
  }

  const token = (await call("auth/v3/tenant_access_token/internal", {
    app_id: config.appId, app_secret: config.secret,
  })).tenant_access_token;
  if (!token) throw new Error("Missing service token");
  const table = "bitable/v1/apps/" + encodeURIComponent(config.base) + "/tables/" + encodeURIComponent(config.table) + "/records";
  const search = (await call(table + "/search?page_size=1", {
    field_names: ["平台帖子 ID"],
    filter: { conjunction: "and", conditions: [{ field_name: "平台帖子 ID", operator: "is", value: [entry.post.key] }] },
  }, token)).data;
  if (search?.items?.length || (search?.total ?? 0) > 0) return null;
  if (!search || (search.total !== undefined && search.total !== 0) ||
    (search.items !== undefined && !Array.isArray(search.items)) ||
    (search.total !== 0 && search.items?.length !== 0)) throw new Error("Incomplete duplicate check");

  const operation = operationId(config.base + "/" + config.table + "/" + entry.post.key);
  const receipt = "OW-" + operation.replaceAll("-", "").slice(0, 14).toUpperCase();
  const fields: Record<string, unknown> = {
    "申请编号": receipt, "处理状态": "待审核", "提交时间": Date.now(),
    "用户 ID": entry.userId, "用户邮箱": entry.email,
    "Workspace ID": entry.workspace.id, "团队名称": entry.workspace.name,
    "平台": entry.post.platform, "平台帖子 ID": entry.post.key, "帖子链接": entry.post.url,
    "社媒账号": entry.handle, "发布日期": entry.published,
    "90天历史": entry.older ? "自报有" : "未声明", "广告合作意向": entry.ads ? "可联系" : "未选择",
    "申报观看或展示次数": entry.count, "预估 Credits": entry.credits,
  };
  if (entry.recording) fields["数据证明链接"] = entry.recording;
  if (entry.proof) {
    const upload = new FormData();
    const video = entry.proof.type === "video/mp4";
    const filename = receipt + (video ? ".mp4" : entry.proof.type === "image/png" ? ".png" : ".jpg");
    upload.set("file_name", filename);
    upload.set("parent_type", video ? "bitable_file" : "bitable_image");
    upload.set("parent_node", config.base);
    upload.set("size", String(entry.proof.size));
    upload.set("file", entry.proof, filename);
    const file = (await call("drive/v1/medias/upload_all", upload, token)).data?.file_token;
    if (!file) throw new Error("Missing attachment token");
    fields["数据证明"] = [{ file_token: file }];
  }
  const created = await call(table + "?client_token=" + operation, { fields }, token);
  if (!created.data?.record?.record_id) throw new Error("Missing review receipt");
  return { receipt };
}
