const channel = ["web", "whatsapp", "telegram", "slack", "imessage"] as const;
const schedule_kind = ["once", "weekly", "monthly", "interval"] as const;
const frequency_band = ["once", "less_than_daily", "daily", "multiple_per_day"] as const;
const mode = ["create", "edit", "duplicate"] as const;
const trigger = ["manual", "schedule"] as const;
export const events = {
  waka_routine_changed: { kind: ["heartbeat", "workflow_discovery"], action: ["pause", "resume"] },
  waka_routine_checked: { kind: ["heartbeat", "workflow_discovery"], outcome: ["skipped", "quiet", "delivered", "paused", "failed"] },
  waka_cover_changed: { enabled: "boolean" },
  waka_cover_delivered: { kind: ["answer", "recap"] },
  waka_usage_report_generated: { outcome: ["ready", "failed", "busy"] },
  waka_scheduled_task_created: {
    channel, schedule_kind, frequency_band, visibility: ["personal", "org"],
    context_mode: ["task", "conversation"], budget_mode: ["default", "zero", "capped"],
    entry_point: ["chat", "form", "duplicate", "setup", "api"],
  },
  waka_schedule_form_opened: { entry_point: ["task_list", "task_detail"], mode, prefilled: "boolean" },
  waka_schedule_save_failed: { phase: ["validation", "save"], reason: ["title", "instruction", "schedule", "target", "aisaBudget", "save"], mode, schedule_kind },
  waka_scheduled_task_changed: {
    action: ["update", "pause", "resume", "cancel"], change_group: ["content", "timing", "audience", "budget", "status", "multiple"], frequency_band, channel,
  },
  waka_scheduled_run_requested: { trigger, channel, context_mode: ["task", "conversation"] },
  waka_scheduled_problem_reported: { problem_class: ["missing_tool", "account_expired", "source_unavailable", "instruction_unclear", "other"], channel, trigger },
  waka_scheduled_delivery_changed: {
    from_state: ["sending", "accepted", "awaiting_reply"], to_state: ["awaiting_reply", "failed", "expired", "resent", "unknown"],
    reason: ["window_closed", "notice_failed", "expired", "invalid_result", "recipient_replied", "send_failed"], channel, failure_notice: "boolean",
  },
  waka_scheduled_result_opened: { entry_point: ["runs_tab", "web_chat"], trigger, age_band: ["today", "week", "older"] },
} as const;
