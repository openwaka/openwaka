import { captureProductEvent } from "@/lib/analytics/product-server";
import { workspaceBlobStore } from "@/lib/api/blob-runtime";
import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { importSkillForOrg, type SkillImportInput } from "@/lib/api/skills-api";
import { githubSkill } from "@/lib/api/skill-github";
import { readImportBytes, SkillImportTooLarge } from "@/lib/api/skill-import-body";
import { SKILL_UPLOAD_LIMITS } from "@/lib/api/skill-upload";
import { DELETE as deleteSkill, GET as getSkill, PATCH as patchSkill } from "../[name]/route";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string }> };

/** A request body past this is refused before it is read: a ZIP plus form overhead, or 100 files of at most 5MB in all. */
const BODY_MAX_BYTES = SKILL_UPLOAD_LIMITS.totalBytes + 1024 * 1024;

/** Preview or confirm one ZIP, picked folder, or skill at a public GitHub commit. */
export async function POST(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const identity = { userId: ctx.actor.userId, orgId };
  const { searchParams } = new URL(request.url);
  const dryRun = searchParams.get("dryRun") === "1";
  // Attribution only. The regular team skill permissions and validation apply to both paths.
  const entry = searchParams.get("entry") === "plugin_preview" ? { entry_point: "plugin_preview" as const } : {};
  let sourceKind: SkillImportInput["kind"] | "unknown" = "unknown";
  function failed(reason: "too_large" | "invalid" | "conflict" | "storage" | "source", body: unknown, status: number) {
    captureProductEvent("waka_skill_import_finished", identity, { ...entry, source_kind: sourceKind, stage: dryRun ? "preview" : "import", outcome: "failure", reason });
    return json(body, status);
  }
  const blobs = workspaceBlobStore();
  const length = Number(request.headers.get("content-length"));
  if (Number.isFinite(length) && length > BODY_MAX_BYTES) return failed("too_large", { error: "too_large", reason: "the upload is too large" }, 413);

  let form: FormData;
  try {
    if (!request.body) throw new Error("missing body");
    const body = await readImportBytes(request.body, BODY_MAX_BYTES);
    form = await new Response(body, { headers: request.headers }).formData();
  } catch (error) {
    return error instanceof SkillImportTooLarge
      ? failed("too_large", { error: "too_large", reason: error.message }, 413)
      : failed("invalid", { error: "invalid_input", reason: "the body must be multipart/form-data" }, 400);
  }
  const zip = form.get("zip");
  const picked = form.getAll("file");
  let input: SkillImportInput;
  const source = form.get("github");
  let pinned: { github: string; commit: string; directory?: string } | undefined;
  if (source !== null) {
    sourceKind = "github";
    if (typeof source !== "string" || zip !== null || picked.length) return failed("invalid", { error: "invalid_input", reason: "Send only one import source." }, 400);
    const commit = form.get("commit");
    const selected = form.get("directory");
    if (!dryRun && typeof commit !== "string") return failed("invalid", { error: "invalid_input", reason: "Preview the repository before importing." }, 400);
    try {
      const pack = await githubSkill(source, typeof commit === "string" ? commit : undefined, typeof selected === "string" ? selected : undefined);
      if (!pack.files) return dryRun
        ? json({ github: pack.github, directories: pack.directories, commit: pack.commit })
        : failed("invalid", { error: "invalid_input", reason: "Select and preview one skill directory." }, 400);
      pinned = { github: pack.github, commit: pack.commit, directory: pack.directory };
      input = { kind: "github", files: pack.files };
    } catch (error) {
      return failed("source", { error: "invalid_input", reason: error instanceof Error ? error.message : "GitHub import failed." }, 400);
    }
  } else if (zip !== null && picked.length === 0) {
    sourceKind = "zip";
    if (typeof zip === "string") return failed("invalid", { error: "invalid_input", reason: "zip must be a file" }, 400);
    input = { kind: "zip", bytes: new Uint8Array(await zip.arrayBuffer()) };
  } else if (zip === null && picked.length > 0) {
    sourceKind = "folder";
    const files = [];
    for (const item of picked) {
      if (typeof item === "string") return failed("invalid", { error: "invalid_input", reason: "file must be a file" }, 400);
      files.push({ path: item.name, size: item.size, read: async () => new Uint8Array(await item.arrayBuffer()) });
    }
    input = { kind: "folder", files };
  } else {
    return failed("invalid", { error: "invalid_input", reason: "send either a zip field or file fields" }, 400);
  }

  const imported = await importSkillForOrg(ctx.actor, input, { dryRun, overwrite: form.get("overwrite") === "1" }, blobs);
  if (!imported.ok) {
    const reason = imported.status === 409 ? "conflict" : imported.status === 413 ? "too_large" : imported.status >= 500 ? "storage" : "invalid";
    return failed(reason, { error: imported.error, ...(imported.reason ? { reason: imported.reason } : {}), ...(imported.name ? { name: imported.name } : {}) }, imported.status);
  }
  captureProductEvent("waka_skill_import_finished", identity, { ...entry, source_kind: input.kind, stage: dryRun ? "preview" : "import", outcome: "success", file_count: imported.result.files.length, ...(!dryRun && { action: imported.result.exists ? "replace" : "create" }) });
  return json({ ...imported.result, ...pinned });
}

/** This static segment also handles requests for a skill named `import`. */
export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  return getSkill(request, { params: Promise.resolve({ orgId, name: "import" }) });
}

export async function DELETE(request: Request, { params }: Params) {
  const { orgId } = await params;
  return deleteSkill(request, { params: Promise.resolve({ orgId, name: "import" }) });
}

export async function PATCH(request: Request, { params }: Params) {
  const { orgId } = await params;
  return patchSkill(request, { params: Promise.resolve({ orgId, name: "import" }) });
}
