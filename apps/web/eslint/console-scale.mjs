// Keeps console spacing and font sizes on the scales in DESIGN.md (Tokens > Spacing, Tokens > Type size).

/** Tailwind steps of 4px: 0, 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 64 and 80px. */
const SPACING = [0, 0.5, 1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20];
/** `2sm`, `md` and `2.5xl` are defined in app/globals.css. */
const SIZES = { xs: 12, "2sm": 13, sm: 14, md: 15, lg: 18, "2.5xl": 26, "3xl": 30 };
/** Tailwind sizes that are not on the scale. */
const OTHER_SIZES = { base: 16, xl: 20, "2xl": 24, "4xl": 36, "5xl": 48, "6xl": 60, "7xl": 72, "8xl": 96, "9xl": 128 };

/** Files written before the scales. Only remove entries: a file that is clean now fails until it leaves the list. */
const NOT_CONVERTED = new Set([
  "app/(app)/(workbench)/account/account-panel.tsx",
  "app/(app)/connect-api/[token]/connect-api.tsx",
  "app/(app)/connect/connect-view.tsx",
  "app/(app)/invite/[id]/invite-view.tsx",
  "app/(app)/join/[token]/join-view.tsx",
  "app/(app)/login/login-form.tsx",
  "app/(app)/onboarding/org/create-team-form.tsx",
  "app/(app)/orgs/page.tsx",
  "components/account-menu.tsx",
  "components/auth-shell.tsx",
  "components/automation-templates.tsx",
  "components/bots-view.tsx",
  "components/browser-sign-ins.tsx",
  "components/channel-card.tsx",
  "components/channels-stale-banner.tsx",
  "components/chat-approval-choices.tsx",
  "components/chat-attachments.tsx",
  "components/chat-link-parts.tsx",
  "components/chat-queue.tsx",
  "components/chat-reply-parts.tsx",
  "components/chat-sign-in-card.tsx",
  "components/chat-skill-highlight.tsx",
  "components/chat-starter-button.tsx",
  "components/chat-view.tsx",
  "components/checkout-view.tsx",
  "components/connector-access.tsx",
  "components/connector-account-tools.tsx",
  "components/connector-accounts.tsx",
  "components/connector-oauth-settings.tsx",
  "components/connector-shared.tsx",
  "components/connector-view.tsx",
  "components/custom-api-detail.tsx",
  "components/custom-api-form.tsx",
  "components/data-table.tsx",
  "components/doc-actions.tsx",
  "components/doc-live-data.tsx",
  "components/doc-reader.tsx",
  "components/doc-share-dialog.tsx",
  "components/docs-ui.tsx",
  "components/docs-view.tsx",
  "components/email-code-sign-in.tsx",
  "components/email-sign-in.tsx",
  "components/event-form-dialog.tsx",
  "components/event-handlers.tsx",
  "components/imessage-link-row.tsx",
  "components/live-browser-view.tsx",
  "components/locale-picker-menu.tsx",
  "components/locale-picker.tsx",
  "components/markdown.tsx",
  "components/mcp-servers.tsx",
  "components/members-view.tsx",
  "components/org-switcher.tsx",
  "components/page-header.tsx",
  "components/person-avatar.tsx",
  "components/reminder-calendar.tsx",
  "components/reminder-detail-view.tsx",
  "components/reminder-form-dialog.tsx",
  "components/reminder-parts.tsx",
  "components/reminder-view.tsx",
  "components/settings-panel.tsx",
  "components/setup-card.tsx",
  "components/setup-view.tsx",
  "components/shell.tsx",
  "components/slack-channel-onboarding-dialog.tsx",
  "components/slack-channels-view.tsx",
  "components/social-sign-in.tsx",
  "components/starter-reward.tsx",
  "components/status-page.tsx",
  "components/system-routines-view.tsx",
  "components/team-member-settings.tsx",
  "components/team-settings-view.tsx",
  "components/teams-card.tsx",
  "components/teams-settings-view.tsx",
  "components/teams-setup.tsx",
  "components/telegram-link-row.tsx",
  "components/time-zone-picker.tsx",
  "components/ui/button.tsx",
  "components/ui/input.tsx",
  "components/ui/select.tsx",
  "components/ui/sheet.tsx",
  "components/ui/sidebar.tsx",
  "components/ui/tabs.tsx",
  "components/ui/textarea.tsx",
  "components/user-menu.tsx",
  "components/whatsapp-link-dialog.tsx",
  "components/workbench-loading.tsx",
  "components/workbench-state.tsx",
]);

// `head` is any variant and minus sign, kept in the suggestion. A `px` step (1px) only lines up borders.
const SPACING_CLASS = /^(?<head>(?:.*:)?!?-?(?:[pm][xytrblse]?|gap(?:-[xy])?|space-[xy])-)(?<value>\d+(?:\.\d+)?|\[[^\]]+\])!?$/;
const SIZE_CLASS = new RegExp(String.raw`^(?<head>(?:.*:)?!?text-)(?<value>${Object.keys(OTHER_SIZES).join("|")}|\[(?:length:|clamp|calc|min|max|\.?\d)[^\]]*\])(?:/\S+)?!?$`);

function arbitraryPx(value) {
  const [, number, unit] = /^\[(?:length:)?([\d.]+)(px|rem)\]$/.exec(value) ?? [];
  return number ? Number(number) * (unit === "rem" ? 16 : 1) : undefined;
}

/** The step nearest to `px`, or both when it is halfway between two. */
function nearest(head, px, steps) {
  if (px === undefined) return "any step in DESIGN.md";
  const distance = Math.min(...steps.map(([, step]) => Math.abs(step - px)));
  return steps.filter(([, step]) => Math.abs(step - px) === distance).map(([name]) => head + name).join(" or ");
}

/** The class to use instead of `name`, or null when `name` is on the scale or sets neither spacing nor a font size. */
function replacement(name) {
  const spacing = SPACING_CLASS.exec(name)?.groups;
  if (spacing) {
    if (SPACING.includes(Number(spacing.value))) return null;
    const px = arbitraryPx(spacing.value) ?? (spacing.value.startsWith("[") ? undefined : Number(spacing.value) * 4);
    return nearest(spacing.head, px, SPACING.map((step) => [step, step * 4]));
  }
  const size = SIZE_CLASS.exec(name)?.groups;
  return size ? nearest(size.head, OTHER_SIZES[size.value] ?? arbitraryPx(size.value), Object.entries(SIZES)) : null;
}

const consoleScale = {
  meta: { type: "problem", schema: [] },
  create(context) {
    const file = context.filename.slice(context.cwd.length + 1).replaceAll("\\", "/");
    const listed = NOT_CONVERTED.has(file);
    let clean = true;
    const check = (node, text) => {
      for (const name of text.split(/\s+/)) {
        const instead = replacement(name);
        if (!instead) continue;
        clean = false;
        if (!listed) context.report({ node, message: `"${name}" is off the scale in DESIGN.md. Nearest step: ${instead}.` });
      }
    };
    return {
      Literal: (node) => {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateElement: (node) => check(node, node.value.cooked),
      "Program:exit": (node) => {
        if (listed && clean) context.report({ node, message: `${file} is on the scale now. Remove it from NOT_CONVERTED in eslint/console-scale.mjs.` });
      },
    };
  },
};

export default consoleScale;
