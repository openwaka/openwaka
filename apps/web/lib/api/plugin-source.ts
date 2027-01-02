import { createHash } from "node:crypto";
import { pluginPreviewEnabled } from "../feature-flags";
import { listedPlugins, listedSource } from "../plugin-list";
import { json, requireOrgAdmin } from "./org-context";
import { githubFiles, GitHubRateLimit, pluginBranch, validBranch } from "./skill-github";
import { readImportBytes, SkillImportTooLarge } from "./skill-import-body";
import { SKILL_UPLOAD_LIMITS, zipFailure, zipUploadFiles } from "./skill-upload";

const bodyLimit = SKILL_UPLOAD_LIMITS.zipBytes + 64 * 1024;
export type PluginParams = { params: Promise<{ orgId: string }> };

export async function pluginAdmin(request: Request, { params }: PluginParams) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!await pluginPreviewEnabled(orgId)) return json({ error: "not_found" }, 404);
  return ctx.actor;
}

export async function pluginForm(request: Request) {
  const kind = "unknown" as const;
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
  return { form, invalid, large };
}

/** Bind the chosen directory to the exact ZIP or the canonical GitHub revision and its update source. */
export async function pluginSource(request: Request) {
  const parsed = await pluginForm(request);
  if ("response" in parsed) return parsed;
  const { form, invalid, large } = parsed;
  const listed = form.get("listed");
  if (listed !== null) {
    const entry = listedPlugins.find(plugin => plugin.id === listed);
    if (!entry || form.getAll("listed").length > 1 || ["github", "zip", "commit", "branch"].some(key => form.has(key))) {
      return invalid("Choose a plugin from the list.");
    }
    // The server's list names the source. The empty branch pins it, so no check or update follows the repository.
    form.set("github", listedSource(entry));
    form.set("commit", entry.commit);
    form.set("branch", "");
  }
  const github = form.get("github"), zip = form.get("zip"), commit = form.get("commit");
  const offset = Number(form.get("offset"));
  if (form.getAll("commit").length > 1 || form.getAll("offset").length > 1) return invalid("Send one commit and page.");
  if (form.getAll("github").length + form.getAll("zip").length !== 1 || form.has("file")) return invalid("Choose one ZIP or GitHub directory.");
  if (!Number.isSafeInteger(offset) || offset < 0 || (offset && github && !commit)) return invalid("Use the page and commit from the preview.");
  const ref = form.get("branch");
  if (form.has("branch") && (!commit || !github || form.getAll("branch").length !== 1 || (ref !== "" && !validBranch(ref)))) {
    return invalid("Use the update source from the preview.");
  }
  const binding = (kind: string, source: string | Uint8Array, branch?: string | null) => {
    const hash = createHash("sha256").update(kind).update(source);
    if (branch !== undefined) hash.update("\0").update(branch ?? "");
    return (directory: string) => hash.copy().update("\0").update(directory).digest("hex");
  };
  if (typeof github === "string" && (commit === null || typeof commit === "string")) {
    const kind = "github" as const;
    try {
      const repo = await githubFiles(github, commit ?? undefined);
      // An absent branch on a pre-upgrade confirmation remains a legacy source. An empty value explicitly pins it.
      const branch = repo.ref !== undefined ? await pluginBranch(repo.github, repo.ref, repo.commit)
        : typeof ref === "string" ? ref || null : undefined;
      return { kind, files: repo.files, form, offset, fingerprint: binding(kind, repo.github, branch),
        origin: { github: repo.github, commit: repo.commit, branch, ...(typeof listed === "string" && { listed }) } };
    } catch (error) {
      return { kind, outcome: "source_error" as const, response: error instanceof GitHubRateLimit
        ? json({ error: "rate_limit", reason: "GitHub is limiting requests. Try again later." }, 429)
        : json({ error: "source", reason: "Check the public GitHub repository, directory and revision." }, 400) };
    }
  }
  if (zip instanceof File && commit === null) {
    const kind = "zip" as const;
    if (zip.size > SKILL_UPLOAD_LIMITS.zipBytes) return { ...large(), kind };
    try {
      const bytes = new Uint8Array(await zip.arrayBuffer());
      return { kind, files: zipUploadFiles(bytes), form, offset, fingerprint: binding(kind, bytes), origin: {} };
    } catch (error) {
      const failure = zipFailure(error);
      return { ...(failure.status === 413 ? large() : invalid(failure.reason)), kind };
    }
  }
  return invalid("Choose one ZIP or GitHub directory.");
}

/** Reading a skill and installing must refer to the same revision, directory and upload. */
export function reviewedPlugin(source: Extract<Awaited<ReturnType<typeof pluginSource>>, { form: FormData }>) {
  const { form } = source;
  const directory = form.get("directory"), fingerprint = form.get("fingerprint");
  if (typeof directory !== "string" || typeof fingerprint !== "string" ||
      form.getAll("directory").length !== 1 || form.getAll("fingerprint").length !== 1 ||
      (source.kind === "github" && !form.get("commit"))) return json({ error: "preview_required" }, 400);
  if (source.fingerprint(directory) !== fingerprint) return json({ error: "preview_changed" }, 409);
  return { directory, fingerprint };
}
