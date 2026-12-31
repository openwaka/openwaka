const inputMethod = ["picker", "paste", "drop", "retry"] as const;
const fileClass = ["image", "video", "audio", "text", "pdf", "other"] as const;
const sizeBand = ["under_1mb", "1_to_5mb", "over_5mb"] as const;
const visibility = ["team", "specific", "public"] as const;
const searchBand = ["none", "one", "few", "many"] as const;

export const events = {
  waka_preferences_opened: { origin: ["skills"] },
  waka_skill_selected: { origin: ["composer", "starter", "skill_card", "skill_detail", "team_settings"], source_kind: ["managed", "team"] },
  waka_skill_used: { invocation_mode: ["command_instruction", "other", "unknown"], source_kind: ["builtin", "team", "plugin", "managed_or_team"] },
  waka_plugin_update_checked: { source_kind: ["github", "zip"], outcome: ["changed", "same", "unavailable", "invalid", "conflict"] },
  waka_plugin_changed: { action: ["install", "update", "enable", "disable", "uninstall"], from_list: "boolean" },
  waka_plugin_request_sent: { outcome: ["sent", "rate_limited", "email_unavailable", "no_admin_email", "email_failed"] },
  waka_plugin_link_clicked: { destination: ["privacy", "terms", "repository", "chat_example", "chat"] },
  waka_plugin_preview_finished: { source_kind: ["github", "zip", "unknown"], outcome: ["plugins", "skill", "skills", "empty", "invalid", "source_error", "too_large"] },
  waka_skill_import_finished: { entry_point: ["plugin_preview"], source_kind: ["folder", "github", "zip", "unknown"], stage: ["preview", "import"], outcome: ["success", "failure"], reason: ["too_large", "invalid", "conflict", "storage", "source"], action: ["create", "replace"], file_count: "count" },
  waka_skill_state_changed: { action: ["enable", "disable", "delete", "save", "copy", "refine"], source_kind: ["managed", "team", "personal"] },
  waka_skill_submission_changed: { action: ["submitted", "published", "returned"], surface: ["chat", "web", "slack", "teams"] },
  waka_skill_exported: { source_kind: ["managed", "team"], format: ["zip"] },
  waka_docs_search_finished: { result_band: searchBand, locale: ["en", "zh", "pt-BR", "de"], surface: ["docs", "help_center"] },
  waka_help_opened: { surface: ["help_center", "direct_message"], channel: ["web", "slack"] },
  waka_site_upload_finished: { outcome: ["stored", "quota", "unsupported", "too_large", "invalid", "unavailable"] },
  waka_upload_started: { input_method: inputMethod, file_class: fileClass, size_band: sizeBand },
  waka_upload_finished: { input_method: inputMethod, file_class: fileClass, size_band: sizeBand, outcome: ["accepted", "failed", "cancelled"], reason: ["too_large", "quota", "network", "failed"] },
  waka_voice_note_finished: { channel: ["slack", "teams", "telegram", "imessage"], outcome: ["success", "empty", "failed", "no_credits"] },
  waka_voice_input_finished: { outcome: ["success", "empty", "failed", "no_credits"], fallback: "boolean", audio_ms: "duration", duration_ms: "duration" },
  waka_phone_notified: { about: ["message", "failure"], outcome: ["accepted", "gone", "failed"] },
  waka_artifact_created: { kind: ["doc"], visibility, source_format: ["markdown", "html", "app"] },
  waka_result_action: { action: ["copy", "copy_link", "download", "export_pdf", "export_csv"], object_kind: ["reply", "file", "doc"], surface: ["chat", "docs", "files", "share_dialog", "scheduled_tasks"], evidence: ["clipboard", "requested", "browser_handoff"], outcome: ["success", "failure"], row_count: "count" },
  waka_doc_domain_requested: { action: ["add", "check", "remove"] },
  waka_doc_domain_finished: { action: ["add", "check", "remove"], outcome: ["pending", "issuing", "live", "disconnected", "rejected", "failed"] },
  waka_site_handoff: { outcome: ["issued", "unavailable", "rejected"] },
  waka_doc_opened: { visibility, viewer_relation: ["creator", "other_member", "visitor", "service_created"], live: "boolean" },
  waka_doc_visibility_changed: { from_scope: visibility, to_scope: visibility, actor_role: ["admin", "member"], live: "boolean" },
  waka_doc_data_changed: { action: ["added", "changed", "removed"], source_count: "count", personal: "boolean", surface: ["chat", "reader"] },
  waka_doc_data_review_shown: { surface: ["share_dialog", "restore_dialog"] },
  waka_doc_data_refreshed: { provider_class: ["catalog", "custom_api", "mcp"], outcome: ["success", "failure"], reason: ["not_allowed", "rejected", "shape", "sign_in", "timeout", "too_large", "unavailable"] },
  waka_doc_version_restored: { source_surface: ["reader", "chat"] },
  waka_file_preview_failed: { file_class: ["image", "video"], reason: ["load_error"], fallback: ["download_link"] },
  waka_doc_access_failed: { reason_class: ["unavailable", "load_failed"], surface: ["reader"] },
  waka_doc_access_requested: { surface: ["reader"] },
  waka_doc_access_request_changed: { action: ["asked", "allowed", "declined"], surface: ["reader", "web", "slack", "teams"], recipient: ["creator", "admin"] },
  waka_recovery_action_taken: { action: ["retry"], surface: ["reader", "docs", "chat"], failure_class: ["doc_load", "attachment_list", "upload", "download"] },
} as const;
