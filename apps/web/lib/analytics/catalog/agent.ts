const channel = ["web", "slack", "whatsapp", "telegram", "imessage", "email", "teams"] as const;
const dimensions = { channel, chat_type: ["p2p", "group"], trigger: ["message", "scheduled", "introduction", "continuation"] } as const;
const approval_kind = ["budget", "batch", "goal", "task_actions", "task_step", "action", "external_post"] as const;
const cost = ["free", "up_to_5c", "up_to_1usd", "over_1usd"] as const;

export const events = {
  waka_composer_action: { action: ["steer", "queue", "flush", "edit", "remove", "send_now", "keep_inline"] },
  waka_next_step: { action: ["shown", "accepted", "dismissed", "sent"], method: ["keyboard", "touch"], edited: "boolean", client: ["web", "app"], place: ["chat", "job"] },
  waka_next_step_action: { action: ["shown", "clicked", "schedule_created"], channel: ["web", "slack", "teams"], client: ["web", "app"], kind: ["schedule", "prompt"], has_schedule: "boolean", count: "count" },
  waka_next_step_generated: { outcome: ["suggested", "none", "failed"], client: ["web", "app"], place: ["chat", "job"] },
  waka_next_step_toggled: { enabled: "boolean" },
  waka_model_command: { command: ["fast", "deep"], stage: ["selected", "applied", "ignored"] },
  waka_turn_finished: {
    ...dimensions, outcome: ["completed", "failed", "cancelled"], reply_kind: ["text", "file", "result", "empty", "no_reply"],
    cancel_reason: ["stop_control", "hook", "other"], has_attachment: "boolean", duration_ms: "duration", tool_count: "count", has_problem: "boolean",
    approval_wait_ms: "duration", tool_ms: "duration", model_ms: "duration",
    schedule_trigger: ["manual", "schedule"], schedule_kind: ["once", "weekly", "monthly", "interval"],
  },
  waka_reply_first_visible: { elapsed_ms: "duration", streaming: "boolean", reply_kind: ["text"] },
  waka_reply_delivery_finished: { channel, outcome: ["sent", "partial", "failed", "unconfirmed"], retry_count: "count", part_count: "count" },
  waka_action_resumed: { ...dimensions, resume_reason: ["approval", "sign_in"] },
  waka_message_send_failed: { ...dimensions, reason: ["refused", "failed", "admission_unconfirmed"] },
  waka_turn_steered: { ...dimensions, merge_count: "count" },
  waka_follow_up_received: { ...dimensions, kind: ["question_answer", "reaction", "edited_mention"] },
  waka_conversation_reset: dimensions,
  waka_reply_stream_recovered: { recovery_method: ["history", "return"], delay_ms: "duration" },
  waka_approval_requested: { ...dimensions, approval_kind, batch_size: "count" },
  waka_approval_resolved: { ...dimensions, approval_kind, wait_ms: "duration", selected_count: "count", replaced: "boolean", for_every_run: "boolean", decision: ["accepted", "declined", "invalid", "failed", "withdrawn", "interrupted", "abandoned", "expired"] },
  waka_approval_answered_in_app: { ...dimensions, decision: ["approve", "deny"] },
  waka_other_chat_read: { ...dimensions, app: ["telegram", "whatsapp", "imessage", "slack", "teams", "any"], outcome: ["found", "none", "unreadable"] },
  waka_approval_presented: { channel, delivery_evidence: ["provider_accepted", "viewport"] },
  waka_approval_action_failed: { ...dimensions, reason: ["wrong_requester", "stale_card", "invalid_selection", "details_undelivered"] },
  waka_approval_policy_changed: { ...dimensions, scope: ["conversation", "team", "personal"], mode: ["budget", "auto", "ask", "off", "reset", "mixed"], entry_point: ["tools", "chat", "approval"] },
  waka_paid_call_quoted: { cost_band: cost, ceiling_known: "boolean", requires_approval: "boolean", blocked: "boolean", budget_mode: ["scheduled", "conversation", "default"] },
  waka_paid_call_finished: { cost_band: cost, charge_known: "boolean", approved: "boolean", outcome: ["completed", "partial", "failed", "unknown"] },
  waka_cloud_browser_toggled: { enabled: "boolean" },
  waka_member_custom_tools_toggled: { enabled: "boolean" },
  waka_browser_run_finished: { ...dimensions, outcome: ["completed", "failed", "cancelled"], step_count: "count", approved_count: "count", duration_ms: "duration" },
  waka_browser_live_opened: { waiting: "boolean" },
  waka_browser_handover_finished: { ...dimensions, outcome: ["done", "skipped", "expired", "interrupted"], wait_ms: "duration" },
  waka_browser_sign_in_changed: { ...dimensions, action: ["saved", "removed"] },
  waka_policy_blocked: { ...dimensions, rule_class: ["tool_policy", "needs_approval", "external_paused", "membership_required"], connector_action: "boolean" },
  waka_credit_blocked: { ...dimensions, reason: ["exhausted", "low_balance_busy", "quote_exceeds_balance", "held_by_pending_jobs"] },
  waka_credit_request_continued: {
    channel, outcome: ["started", "dropped"],
    reason: ["expired", "new_message", "cancelled", "access", "audience_changed", "session_ended", "not_started"],
    wait_band: ["up_to_10m", "up_to_1h", "up_to_6h", "over_6h"],
  },
} as const;
