const channel = ["whatsapp", "telegram", "imessage", "slack"] as const;
const provider = [...channel, "catalog", "custom_mcp", "custom_api", "ads", "social", "asaas"] as const;
const kind = ["channel", "connector"] as const;
export const searchCategories = [
  "cross_border_ecommerce", "marketing", "social", "finance", "data", "productivity", "communication", "documents", "ai",
  "storage", "design_media", "location", "developer_tools", "security", "leads", "seo", "ads-social", "commerce", "other",
] as const;
const scope = ["team", "personal"] as const;
const accessScope = ["team", "department", "shared", "personal"] as const;

const entryPoint = ["console", "chat", "direct_install", "setup", "channels", "app", "tools_page", "start"] as const;

export const events = {
  waka_email_confirmation: { outcome: ["held", "confirmed", "dismissed"] },
  waka_email_confirmation_clicked: { action: ["confirm", "dismiss"] },
  waka_connection_started: { kind, provider_class: provider, method: ["oauth", "link_code", "api_key", "custom", "headers", "none"], scope, entry_point: entryPoint },
  waka_connection_failed: { kind, provider_class: provider, phase: ["start", "exchange", "submit"], reason: ["provider", "denied", "expired", "identity", "configuration", "credential", "conflict", "invalid_state", "forbidden"], entry_point: entryPoint, duration_ms: "duration" },
  waka_admin_approval_interacted: { surface: ["console", "chat", "result"], action: ["link_copied", "approved", "declined"] },
  waka_connector_accounts_renamed: { batch_size: "count" },
  waka_connector_action_finished: { provider_class: ["catalog", "custom_api", "custom_mcp", "asaas"], operation_class: ["read", "write", "destructive"], scope, outcome: ["success", "failed", "unknown"], duration_ms: "duration", task_approved: "boolean" },
  waka_connection_prompt_presented: { kind: ["connector", "channel", "unspecified"], provider_class: provider, source_surface: ["web", "telegram", "slack", "imessage", "email", "whatsapp"] },
  waka_connection_test_finished: { kind: ["custom_mcp"], auth_method: ["oauth", "headers", "bearer", "none"], outcome: ["success", "failed"], reason: ["authentication", "other"] },
  waka_connection_reauth_required: { provider_class: ["catalog", "custom_mcp"], reason: ["revoked", "expired", "grant_lost"], scope },
  waka_connection_scope_changed: { kind: ["catalog", "custom_mcp", "custom_api"], scope: accessScope, previous_scope: accessScope, shared_count: "count", left: "boolean", external_access: "boolean" },
  waka_channel_policy_changed: { channel: ["slack", "teams"], policy_kind: ["workspace_external", "workspace_external_prompt", "team_accounts", "channel", "follow_ups", "reply_without_mention", "workspace_reply_without_mention", "access_list"], enabled: "boolean", thread_reply: ["auto", "preview"], new_posts: ["auto", "preview"], external_prompt: "boolean" },
  waka_channel_access_refused: { channel: ["slack", "teams"], reason: ["guest", "unknown", "external", "workspace_policy", "blocked", "not_listed"], audience_class: ["direct", "room"] },
  waka_slack_external_access: { action: ["mention", "direct_message", "later"], outcome: ["delivered", "unreachable", "dismissed"] },
  waka_slack_notice_interacted: {
    surface: ["channels", "setup", "login", "onboarding"], action: ["shown", "retry", "use_web", "dismiss"],
    result: ["denied", "invalid_state", "forbidden", "workspace_taken", "wrong_workspace", "exchange_failed", "not_configured", "email_required", "sign_in_required", "team_limit"],
  },
  waka_slack_oauth_abandoned_return: { entry_point: ["setup", "channels"], surface: ["setup", "channels"], duration_ms: "duration" },
  waka_slack_onboarding_channels: { surface: ["setup", "channels", "settings"], action: ["shown", "skipped", "load_failed", "copy_invite", "missing_scope", "submit"] },
  waka_channel_opened: { channel: ["slack"], surface: ["channels"] },
  waka_slack_channels_joined: { joined_count: "count", existing_count: "count", failed_count: "count", missing_scope: "boolean" },
  waka_slack_teammates_invited: { sent_count: "count", failed_count: "count", reminded_count: "count" },
  waka_slack_invitation_answered: { action: ["role", "skip", "stop", "undo"] },
  waka_slack_form_posted: { kind: ["form", "answers"], respondents: ["requester", "anyone"] },
  waka_slack_thread_control: { action: ["mute", "unmute", "stop_text", "stop_button"] },
  waka_slack_list_action_finished: { action: ["create", "read", "edit"], outcome: ["success", "partial", "failed", "unconfirmed"] },
  waka_slack_channel_action_finished: {
    channel: ["slack"], action: ["create", "invite", "join", "topic", "remove", "archive", "leave", "availability"], visibility: ["public", "private"],
    outcome: ["success", "partial", "failed", "unconfirmed", "blocked"], reason: ["permission", "workspace_policy", "name", "other"],
    people_band: ["zero", "one", "two_to_five", "more_than_five"],
  },
  waka_slack_relay_finished: { choice: ["thread", "private"], outcome: ["sent", "refused", "unconfirmed"] },
  waka_channel_member_joined: { channel: ["slack", "teams"], account_kind: ["placeholder", "account"] },
  waka_channel_welcome_sent: { channel: [...channel, "teams"], trigger: ["link", "bot_joined", "dm_opened", "install", "first_dm"], outcome: ["success", "failed"] },
  waka_catalog_accounts_loaded: { retry: "boolean", missing: ["none", "social", "ads", "both"] },
  waka_catalog_search_finished: { catalog: ["connectors", "skills", "custom"], category: searchCategories, filter_kind: ["query", "category", "query_category"], result_band: ["zero", "one", "two_to_ten", "more_than_ten"] },
  waka_catalog_item_opened: { catalog: ["connectors", "skills", "custom_mcp", "custom_api", "plugins"], entry_point: ["browse", "search", "connected", "skill_detail", "plugin_preview", "skill_draft"], rank_band: ["first", "two_to_five", "later"] },
} as const;
