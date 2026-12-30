import { captureProductEvent } from "@/lib/analytics/product-server";
import { evaluateBooleanFlag } from "@/lib/feature-flags";
import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { previewPlugins } from "@/lib/api/plugin-preview";
import { githubFiles } from "@/lib/api/skill-github";
import { readImportBytes, SkillImportTooLarge } from "@/lib/api/skill-import-body";
import { SKILL_UPLOAD_LIMITS, zipFailure, zipUploadFiles } from "@/lib/api/skill-upload";

const bodyLimit = SKILL_UPLOAD_LIMITS.zipBytes + 64 * 1024;

/** Read-only inspection. No connection, authorization, or installation is created by this route. */
export async function POST(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!await evaluateBooleanFlag("plugin-preview", false, { team: { id: orgId } })) return json({ error: "not_found" }, 404);
  let source: "unknown" | "github" | "zip" = "unknown";
  const finish = (outcome: "plugins" | "invalid" | "skills" | "empty" | "too_large" | "source_error", body: unknown, status = 200) => {
    captureProductEvent("waka_plugin_preview_finished", { userId: ctx.actor.userId, orgId }, { source_kind: source, outcome });
    return json(body, status);
  };
  const invalid = (reason: string) => finish("invalid", { error: "invalid_input", reason }, 400);
  const large = () => finish("too_large", { error: "too_large", reason: "The ZIP must be 4 MB or smaller." }, 413);
  if (Number(request.headers.get("content-length")) > bodyLimit) return large();
  let form: FormData;
  try {
    if (!request.body) return invalid("Missing preview source.");
    const bytes = await readImportBytes(request.body, bodyLimit);
    form = await new Response(bytes, { headers: request.headers }).formData();
  } catch (error) {
    return error instanceof SkillImportTooLarge ? large() : invalid("Send a multipart form.");
  }
  const github = form.get("github");
  const zip = form.get("zip");
  const commit = form.get("commit");
  const offset = Number(form.get("offset"));
  if (form.getAll("commit").length > 1 || form.getAll("offset").length > 1) return invalid("Send one commit and page.");
  if (form.getAll("github").length + form.getAll("zip").length !== 1 || form.has("file")) return invalid("Choose one ZIP or GitHub directory.");
  if (!Number.isSafeInteger(offset) || offset < 0 || (offset && github && !commit)) return invalid("Use the page and commit from the preview.");
  let result;
  if (typeof github === "string" && (commit === null || typeof commit === "string")) {
    source = "github";
    try {
      const repo = await githubFiles(github, commit ?? undefined);
      result = { ...await previewPlugins(repo.files, offset), github: repo.github, commit: repo.commit };
    } catch {
      return finish("source_error", { error: "source", reason: "Check the public GitHub repository, directory and revision." }, 400);
    }
  } else if (zip instanceof File && commit === null) {
    source = "zip";
    if (zip.size > SKILL_UPLOAD_LIMITS.zipBytes) return large();
    try {
      result = await previewPlugins(zipUploadFiles(new Uint8Array(await zip.arrayBuffer())), offset);
    } catch (error) {
      const failure = zipFailure(error);
      return failure.status === 413 ? large() : invalid(failure.reason);
    }
  } else return invalid("Choose one ZIP or GitHub directory.");
  const hasUsable = result.plugins.some(plugin => plugin.ok);
  return finish(result.kind === "plugins" && !hasUsable ? "invalid" : result.kind, result);
}
