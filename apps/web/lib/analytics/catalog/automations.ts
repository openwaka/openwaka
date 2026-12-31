const channel = ["web", "whatsapp", "telegram", "slack", "imessage", "teams"] as const;
const schedule_kind = ["once", "weekly", "monthly", "interval"] as const;
const frequency_band = ["once", "less_than_daily", "daily", "multiple_per_day"] as const;
const mode = ["create", "edit", "duplicate"] as const;
const trigger = ["manual", "schedule"] as const;
const handlerType = ["agent", "script"] as const;
const routine = ["heartbeat", "workflow_discovery"] as const;
export const events = {
  waka_event_handler_changed: {
    kind: ["webhook", "slack_channel", "teams_channel", "app"], action: ["create", "pause", "resume", "delete", "update", "setup"], handler_type: handlerType,
    delivery_channel: ["web", "slack_dm", "chat"],
  },
  waka_event_run_finished: { status: ["completed", "failed", "skipped", "dry_run"], handler_type: handlerType },
  waka_comment_requests_changed: { enabled: "boolean", surface: ["console", "chat"] },
  waka_comment_request_finished: {
    outcome: ["answered", "sent_private", "failed", "unknown"], audience: ["private", "internal", "external", "unverified"],
    file_type: ["document", "spreadsheet", "presentation"], duration_ms: "duration",
  },
  waka_comment_draft_decided: { decision: ["posted", "discarded"], outcome: ["ok", "unavailable", "unknown"] },
  waka_event_script_previewed: { outcome: ["output", "silent", "error", "timeout", "unavailable"] },
  waka_event_handlers_opened: { view: ["list", "calendar"] },
  waka_scheduled_task_created: {
    channel, schedule_kind, frequency_band, visibility: ["personal", "org"],
    context_mode: ["task", "conversation"], budget_mode: ["default", "zero", "capped"],
    entry_point: ["chat", "form", "duplicate", "setup", "start", "tools_page", "api"],
    approved_action_count: "count",
  },
  waka_automation_template_started: {
    category: ["team-ops", "sales-growth", "engineering", "personal"], scope: ["team", "personal"],
    rerun: "boolean", destination: ["web", "slack"],
  },
  waka_job_started: { start: ["written", "suggested", "task"] },
  waka_chat_list_used: {
    action: ["new", "open", "delete", "search"], target: ["main", "other"], indicator: ["none", "working", "asks", "failed", "unread"],
    group: ["pinned", "recent", "archived"], surface: ["sidebar", "sheet", "header", "search", "keyboard"],
  },
  waka_schedule_form_opened: { entry_point: ["task_list", "task_detail"], mode, prefilled: "boolean" },
  waka_schedule_save_failed: { phase: ["validation", "save"], reason: ["title", "instruction", "schedule", "target", "aisaBudget", "save"], mode, schedule_kind },
  waka_scheduled_task_changed: {
    action: ["update", "pause", "resume", "cancel"], change_group: ["content", "timing", "audience", "budget", "status", "approvals", "multiple"], frequency_band, channel, approved_action_count: "count",
  },
  waka_quiet_task_changed: {
    action: ["asked", "kept", "weekly", "paused"], channel, answered_by: ["button", "console", "chat", "edit", "run_now", "reply", "emoji", "doc"],
  },
  waka_goal_draft_opened: { resumed: "boolean" },
  waka_goal_draft_started: {},
  waka_goal_plan_decided: { decision: ["approved", "declined"], cap_changed: "boolean", surface: ["goal", "chat"] },
  waka_goal_answered: { kind: ["question", "approval"], method: ["button", "message"], by: ["owner", "participant"] },
  waka_goal_changed: { action: ["pause", "complete", "resume", "reopen", "stop", "cap", "visibility", "people", "offer", "take_back", "decline", "accept", "take_over"] },
  waka_team_goals_opened: { goal_count: "count", private_count: "count", waiting_count: "count" },
  waka_activity_opened: { approval_count: "count", goal_count: "count", run_count: "count" },
  waka_activity_action: { action: ["open", "dismiss", "remove", "undo"], item: ["approval", "goal", "run"] },
  waka_scheduled_run_requested: { trigger, channel, context_mode: ["task", "conversation"] },
  waka_scheduled_resend_clicked: { channel },
  waka_scheduled_result_resent: { channel, outcome: ["delivered", "failed", "unknown", "awaiting_reply", "awaiting_approval"] },
  waka_scheduled_run_continued: { stop_reason: ["approval", "limit", "credits", "unfinished", "error"], channel, repeated: "boolean" },
  waka_scheduled_problem_reported: { problem_class: ["missing_tool", "account_expired", "source_unavailable", "instruction_unclear", "other"], channel, trigger },
  waka_scheduled_delivery_changed: {
    from_state: ["sending", "accepted", "awaiting_reply"], to_state: ["awaiting_reply", "failed", "expired", "resent", "unknown"],
    reason: ["window_closed", "notice_failed", "expired", "invalid_result", "recipient_replied", "send_failed"], channel, failure_notice: "boolean",
  },
  waka_system_routine_toggled: {
    routine, action: ["pause", "resume"], previous: ["none", "manual", "not_enabled", "quiet_small_workspace", "quiet_free_84d"],
  },
  waka_system_routine_run: {
    routine, outcome: ["delivered", "silent", "failed", "no_activity", "quiet", "paused", "no_channel", "nothing_to_read", "no_credits"], app: ["slack", "teams"],
    channel_posts: "count", dms: "count", steps: "count", cost_micros: "count",
    channels_read: "count", channels_saved: "count", threads_read: "count", reads_refused: "count",
    end_reason: ["sent", "nothing_new", "resolved", "being_handled", "could_not_read", "not_sure", "unstated"],
  },
  waka_system_routines_opened: {},
  waka_ooo_cover_toggled: { enabled: "boolean" },
  waka_ooo_cover_delivered: { source_count: "count" },
  waka_ooo_cover_not_sent: { reason: ["silent", "failed", "no_credits"] },
  waka_ooo_recap_finished: { outcome: ["delivered", "failed"], thread_count: "count" },
  waka_scheduled_result_opened: { entry_point: ["runs_tab", "web_chat"], trigger, age_band: ["today", "week", "older"] },
} as const;
