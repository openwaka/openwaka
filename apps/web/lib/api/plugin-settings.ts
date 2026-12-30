import { captureProductEvent } from "../analytics/product-server";
import { pluginPreviewEnabled } from "../feature-flags";
import { workspaceBlobStore } from "./blob-runtime";
import type { OrgActor } from "./org-context";
import { isOrgAdminRole } from "./org-role";
import { changePlugin } from "./plugin-store";

/** Both entry points resolve the member again before applying an approved change. */
export async function setPluginEnabled(actor: OrgActor, id: string, enabled: boolean, expectedRevision?: string) {
  const { organizationId: orgId, userId, source } = actor;
  if (!isOrgAdminRole(actor.role)) return { ok: false, status: 403, error: "forbidden" } as const;
  if (!await pluginPreviewEnabled(orgId)) return { ok: false, status: 404, error: "not_found" } as const;
  const result = await changePlugin(workspaceBlobStore().objects(), orgId, id, enabled, expectedRevision);
  if (result.ok && result.changed) captureProductEvent("waka_plugin_changed", { orgId, userId, source },
    { action: enabled ? "enable" : "disable" });
  return result;
}
