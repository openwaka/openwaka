const amountBands = ["under_5", "5_to_24", "25_to_99", "100_plus"] as const;
const starterStages = ["signup", "slack", "chat_app", "team"] as const;
const kinds = ["subscription", "upgrade", "downgrade", "top_up"] as const;

export const events = {
  waka_usage_command_selected: {},
  waka_usage_read: { scope: ["team", "self"], range: ["7d", "30d", "90d", "cycle"], outcome: ["loaded", "empty", "failed"] },
  waka_starter_stage_unlocked: { stage: starterStages, amount_band: amountBands },
  waka_starter_reward_shown: { stage: starterStages, surface: ["setup", "toast"] },
  waka_starter_reward_next_clicked: { stage: starterStages },
  waka_credit_dm_finished: { kind: ["usage", "budget", "empty"], outcome: ["all", "partial", "none", "disconnected"] },
  waka_credit_request_sent: { outcome: ["sent", "rate_limited", "email_unavailable", "no_admin_email", "email_failed"] },
  waka_offer_login_required: {},
  waka_offer_opened: { eligibility: ["admin", "member", "subscribed", "unavailable"] },
  waka_promotion_checked: { entry_point: ["link", "manual"], currency: ["usd", "brl"], outcome: ["applied", "invalid", "used", "expired", "ineligible", "currency", "subscribed", "unavailable"] },
  waka_discount_redeemed: { fully_discounted: "boolean" },
  waka_plan_selected: { kind: kinds, currency: ["usd", "brl"], amount_band: amountBands },
  waka_checkout_started: { kind: kinds, currency: ["usd", "brl"], promotion: "boolean" },
  waka_checkout_failed: { kind: kinds, phase: ["request"], reason: ["rejected", "unavailable", "no_redirect", "promotion_used", "promotion_invalid", "promotion_first_time"] },
  waka_trial_state_changed: { to_state: ["active", "revoked"] },
  waka_subscription_changed: { action: ["created", "ended", "upgraded", "downgraded", "cancel_scheduled", "restored", "plan_changed", "status_changed"], status: ["active", "trialing", "past_due", "canceled", "unpaid", "paused", "incomplete", "incomplete_expired"] },
  waka_payment_failed: { kind: ["subscription_started", "subscription_renewed", "subscription_upgraded", "top_up", "auto_top_up"], attempt_band: ["first", "repeat", "unknown"] },
  waka_auto_top_up_changed: { enabled: "boolean", threshold_band: amountBands, amount_band: amountBands, mode: ["card", "reminder"] },
  waka_entitlement_applied: { kind: ["plan", "top_up"], latency_band: ["under_minute", "under_hour", "hour_plus"] },
  waka_async_charge_settled: {
    observed_by: ["chat", "background"], cost_band: ["free", "up_to_5c", "up_to_1usd", "over_1usd"], vs_hold: ["equal", "under", "over"],
    latency_band: ["under_5m", "under_1h", "under_24h", "over_24h"], balance_covered: "boolean",
  },
  waka_async_charge_expired: { has_read_call: "boolean", hold_band: ["free", "up_to_5c", "up_to_1usd", "over_1usd"] },
  waka_feature_exposed: { experiment_code: ["slack_external_permissions", "slack_external_ux"], variant: ["enabled"], surface: ["slack_review"] },
} as const;
