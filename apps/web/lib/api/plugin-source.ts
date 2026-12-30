import { createHash } from "node:crypto";
import { evaluateBooleanFlag } from "../feature-flags";
import { json, requireOrgAdmin } from "./org-context";
import { githubFiles } from "./skill-github";
import { readImportBytes, SkillImportTooLarge } from "./skill-import-body";
import { SKILL_UPLOAD_LIMITS, zipFailure, zipUploadFiles } from "./skill-upload";

const bodyLimit = SKILL_UPLOAD_LIMITS.zipBytes + 64 * 1024;
export type PluginParams = { params: Promise<{ orgId: string }> };

export async function pluginAdmin(request: Request, { params }: PluginParams) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!await evaluateBooleanFlag("plugin-preview", false, { team: { id: orgId } })) return json({ error: "not_found" }, 404);
  return ctx.actor;
}

/** Bind the chosen directory to the exact ZIP or the canonical, commit-qualified GitHub directory. */
export async function pluginSource(request: Request) {
  let kind: "unknown" | "github" | "zip" = "unknown";
  const invalid = (reason: string) => ({ kind, outcome: "invalid" as const, response: json({ error: "invalid_input", reason }, 400) });
  const large = () => ({ kind, outcome: "too_large" as const, response: json({ error: "too_large", reason: "The ZIP must be 4 MB or smaller." }, 413) });
  if (Number(request.headers.get("content-length")) > bodyLimit) return large();
  let form: FormData;
  try {
    if (!request.body) return invalid("Missing preview source.");
    const bytes = await readImportBytes(request.body, bodyLimit);
    form = await new Response(bytes, { headers: request.headers }).formData();
  } catch (error) {
    return error instanceof SkillImportTooLarge ? large() : invalid("Send a multipart form.");
  }
  const github = form.get("github"), zip = form.get("zip"), commit = form.get("commit");
  const offset = Number(form.get("offset"));
  if (form.getAll("commit").length > 1 || form.getAll("offset").length > 1) return invalid("Send one commit and page.");
  if (form.getAll("github").length + form.getAll("zip").length !== 1 || form.has("file")) return invalid("Choose one ZIP or GitHub directory.");
  if (!Number.isSafeInteger(offset) || offset < 0 || (offset && github && !commit)) return invalid("Use the page and commit from the preview.");
  const binding = (source: string | Uint8Array) => {
    const hash = createHash("sha256").update(kind).update(source);
    return (directory: string) => hash.copy().update("\0").update(directory).digest("hex");
  };
  if (typeof github === "string" && (commit === null || typeof commit === "string")) {
    kind = "github";
    try {
      const repo = await githubFiles(github, commit ?? undefined);
      return { kind, files: repo.files, form, offset, fingerprint: binding(repo.github), origin: { github: repo.github, commit: repo.commit } };
    } catch {
      return { kind, outcome: "source_error" as const,
        response: json({ error: "source", reason: "Check the public GitHub repository, directory and revision." }, 400) };
    }
  }
  if (zip instanceof File && commit === null) {
    kind = "zip";
    if (zip.size > SKILL_UPLOAD_LIMITS.zipBytes) return large();
    try {
      const bytes = new Uint8Array(await zip.arrayBuffer());
      return { kind, files: zipUploadFiles(bytes), form, offset, fingerprint: binding(bytes), origin: {} };
    } catch (error) {
      const failure = zipFailure(error);
      return failure.status === 413 ? large() : invalid(failure.reason);
    }
  }
  return invalid("Choose one ZIP or GitHub directory.");
}
