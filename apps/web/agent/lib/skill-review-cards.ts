import type { SkillSubmissionContent, SkillSubmissionDetail, SkillSubmissionSummary } from "../../lib/api/skill-submission-types";
import { appBaseURL } from "../../lib/auth/origin";
import type { Locale } from "../../lib/locale";
import { withOrg } from "../../lib/org-link";
import { personalDataLine, replacedSkill, RETURN_REASON_MAX, SKILL_REVIEW_COPY, skillOutcome, skillSubmissionPath, submitterName } from "../../lib/skill-review-copy";

/** The card an admin decides on, for Slack and Teams. A draft too long for a card says so and links to the Skills page. */

export const SKILL_ACTIONS = { publish: "waka_skill_publish", return: "waka_skill_return", file: "waka_skill_file" } as const;
export const SKILL_RETURN_VIEW = "waka_skill_return_reason";

type Pending = SkillSubmissionDetail & { content: SkillSubmissionContent };
type Block = Record<string, unknown>;

/** As Slack counts them. It refuses a message whose blocks hold more than about 13,000 characters. */
const SLACK_BODY = 8_000;
const SLACK_DIFF = 2_500;
const SLACK_FILES = 10;
const SLACK_FILE = 30_000;
/** Bytes, as they are sent. Teams refuses a card above 28 KB. */
const TEAMS_BODY = 11_000;
const TEAMS_DIFF = 4_500;
const TEAMS_BYTES = 20_000;

export function cut(text: string, max: number) {
  if (text.length <= max) return { text, cut: false };
  // Half of a character pair at the end is invalid text.
  const end = /[\uD800-\uDBFF]/.test(text[max - 1]!) ? max - 1 : max;
  return { text: text.slice(0, end) + "…", cut: true };
}

const sentBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** Slack counts `<`, `>` and `&` as the escapes it stores them as. */
const slackChars = (text: string) => text.replace(/[<>&]/g, mark => mark === "&" ? "&amp;" : "&lt;").length;

/** The longest start of the text that takes at most `max` as the app counts it: bytes for Teams, where Chinese takes three a character. */
function cutSent(text: string, max: number, size: (text: string) => number) {
  if (size(text) <= max) return { text, cut: false };
  let [fits, over] = [0, Math.min(text.length, max)];
  while (over - fits > 1) {
    const middle = (fits + over) >> 1;
    if (size(text.slice(0, middle)) <= max) fits = middle; else over = middle;
  }
  return cut(text, fits);
}

const pageUrl = (submission: { id: string; name: string }, organizationId: string) => {
  const base = appBaseURL()?.replace(/\/+$/, "");
  return base && base + withOrg(skillSubmissionPath(submission), organizationId);
};

function changeText(content: SkillSubmissionContent, locale: Locale) {
  const copy = SKILL_REVIEW_COPY[locale];
  return (content.changes ?? []).map(({ path, change, lines }) =>
    [change === "changed" ? path : `${path} (${copy[change]})`, ...lines].join("\n")).join("\n\n");
}

const facts = (item: Pending, locale: Locale) => ({
  copy: SKILL_REVIEW_COPY[locale],
  replaced: replacedSkill(item.content, item.name, locale),
  personal: item.content.personalData.map(found => personalDataLine(found, locale)),
  // SKILL.md is the content above. Every other file, script or not, can tell Waka what to do.
  files: item.content.files.filter(file => file.path !== "SKILL.md"),
});

export const plain = (text: string, max = 3_000) => ({ type: "plain_text", text: cut(text, max - 1).text, emoji: false });
export const section = (text: string): Block => ({ type: "section", text: plain(text) });
const verbatim = (text: string): Block[] => (text.match(/[\s\S]{1,2900}/gu) ?? []).map(part => ({
  type: "rich_text", elements: [{ type: "rich_text_preformatted", elements: [{ type: "text", text: part }] }],
}));

export const slackMessage = (text: string, blocks: Block[]) => ({ text, mrkdwn: false, unfurl_links: false, unfurl_media: false, blocks });

export function slackSkillCard(item: Pending, organizationId: string, locale: Locale, notice?: string) {
  const { copy, replaced, personal, files } = facts(item, locale);
  const { content } = item;
  const title = copy.title(submitterName(item, locale));
  const body = cutSent(content.instructions, SLACK_BODY, slackChars);
  const diff = content.changes && cutSent(changeText(content, locale), SLACK_DIFF, slackChars);
  const people = cut(personal.join("\n"), 600);
  const url = pageUrl(item, organizationId);
  const buttons: Block[] = files.slice(0, SLACK_FILES).map(({ path }) => ({
    type: "button", action_id: `${SKILL_ACTIONS.file}:${path}`.slice(0, 255), text: plain(path, 75), value: JSON.stringify({ id: item.id, path }),
  }));
  const rows: Block[] = [];
  for (let i = 0; i < buttons.length; i += 5) rows.push({ type: "actions", elements: buttons.slice(i, i + 5) });
  return slackMessage(title, [
    { type: "header", text: plain(title, 150) },
    ...(notice ? [section(notice)] : []),
    section(`${copy.name}: ${item.name}\n${copy.purpose}: ${item.description}`),
    ...(personal.length ? [section(`${copy.personal}\n${people.text}`)] : []),
    ...(replaced ? [section(replaced)] : []),
    ...(diff ? [section(copy.changes), ...verbatim(diff.text)] : []),
    section(copy.content), ...verbatim(body.text),
    ...(rows.length ? [section(copy.files), ...rows] : []),
    ...(body.cut || diff?.cut || people.cut || files.length > SLACK_FILES ? [section(copy.cut)] : []),
    { type: "actions", elements: [
      { type: "button", action_id: SKILL_ACTIONS.publish, style: "primary", text: plain(content.changes ? copy.replace : copy.publish, 75), value: JSON.stringify({ id: item.id, revision: content.revision }) },
      { type: "button", action_id: SKILL_ACTIONS.return, text: plain(copy.return, 75), value: JSON.stringify({ id: item.id }) },
      ...(url ? [{ type: "button", action_id: "waka_skill_open", text: plain(copy.open, 75), url }] : []),
    ] },
  ]);
}

/** Who decided, and why. Someone who is no longer an admin reads neither. */
const settled = (item: SkillSubmissionSummary, locale: Locale, admin: boolean) =>
  admin ? { outcome: skillOutcome(item, locale) ?? "", reason: item.returnReason } : { outcome: SKILL_REVIEW_COPY[locale].adminOnly, reason: null };

/** What stays of a card once the draft is decided. */
export function slackSettledSkillCard(item: SkillSubmissionSummary, locale: Locale, admin = true) {
  const copy = SKILL_REVIEW_COPY[locale];
  const { outcome, reason } = settled(item, locale, admin);
  return slackMessage(`${item.name}: ${outcome}`, [
    section(copy.settledTitle(submitterName(item, locale))),
    section(`${copy.name}: ${item.name}\n${copy.purpose}: ${item.description}`),
    { type: "context", elements: [plain([outcome, reason].filter(Boolean).join("\n"))] },
  ]);
}

export function slackReturnView(item: SkillSubmissionSummary, locale: Locale) {
  const copy = SKILL_REVIEW_COPY[locale];
  return {
    type: "modal", callback_id: SKILL_RETURN_VIEW, private_metadata: JSON.stringify({ id: item.id }),
    title: plain(copy.return, 24), submit: plain(copy.return, 24), close: plain(copy.cancel, 24),
    blocks: [
      section(copy.settledTitle(submitterName(item, locale)) + "\n" + item.name),
      { type: "input", block_id: "reason", label: plain(copy.reason), element: { type: "plain_text_input", action_id: "reason", multiline: true, max_length: RETURN_REASON_MAX } },
    ],
  };
}

export function slackNoticeView(title: string, text: string, locale: Locale) {
  return { type: "modal", title: plain(title, 24), close: plain(SKILL_REVIEW_COPY[locale].close, 24), blocks: [section(text)] };
}

export function slackFileView(item: Pending, organizationId: string, path: string, locale: Locale) {
  const copy = SKILL_REVIEW_COPY[locale];
  const text = item.content.files.find(file => file.path === path)?.text;
  const shown = text == null ? null : cut(text, SLACK_FILE);
  const url = pageUrl(item, organizationId);
  return {
    type: "modal", title: plain(item.name, 24), close: plain(copy.close, 24),
    blocks: [
      section(path),
      ...(shown ? verbatim(shown.text) : [section(copy.notText)]),
      ...(shown?.cut ? [section(copy.cut)] : []),
      ...(url && (!shown || shown.cut) ? [{ type: "actions", elements: [{ type: "button", action_id: "waka_skill_open", text: plain(copy.open, 75), url }] }] : []),
    ],
  };
}

type Style = { weight?: "Bolder"; size?: "Medium"; fontType?: "Monospace" };
// TextRun is literal. A TextBlock would render links and formatting from the draft.
export const run = (text: string, style: Style = {}): Block => ({ type: "RichTextBlock", inlines: [{ type: "TextRun", text: text || "\u00a0", ...style }] });
const fact = (label: string, text: string): Block => ({ type: "RichTextBlock", inlines: [{ type: "TextRun", text: label + ": ", weight: "Bolder" }, { type: "TextRun", text }] });

export const teamsMessage = (body: Block[], actions: Block[] = []) => ({
  type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: { type: "AdaptiveCard", version: "1.5", body, actions } }],
});

export function teamsSkillCard(item: Pending, organizationId: string, locale: Locale, notice?: string) {
  const { copy, replaced, personal, files } = facts(item, locale);
  const { content } = item;
  const body = cutSent(content.instructions, TEAMS_BODY, sentBytes);
  const diff = content.changes && cutSent(changeText(content, locale), TEAMS_DIFF, sentBytes);
  const people = cut(personal.join("\n"), 600);
  const url = pageUrl(item, organizationId);
  const main: Block[] = [
    run(copy.title(submitterName(item, locale)), { weight: "Bolder", size: "Medium" }),
    ...(notice ? [run(notice)] : []),
    fact(copy.name, item.name), fact(copy.purpose, item.description),
    ...(personal.length ? [run(copy.personal, { weight: "Bolder" }), run(people.text)] : []),
    ...(replaced ? [run(replaced, { weight: "Bolder" })] : []),
    ...(diff ? [run(diff.text, { fontType: "Monospace" })] : []),
    run(copy.content, { weight: "Bolder" }), run(body.text, { fontType: "Monospace" }),
  ];
  const data = { wakaSkill: item.id };
  const actions: Block[] = [
    { type: "Action.Submit", title: content.changes ? copy.replace : copy.publish, style: "positive", data: { ...data, decision: "publish", revision: content.revision } },
    { type: "Action.ShowCard", title: copy.return, card: { type: "AdaptiveCard", version: "1.5",
      body: [{ type: "Input.Text", id: "reason", label: copy.reason, isMultiline: true, isRequired: true, errorMessage: copy.reason, maxLength: RETURN_REASON_MAX }],
      actions: [{ type: "Action.Submit", title: copy.sendBack(submitterName(item, locale)), data: { ...data, decision: "return" } }] } },
    ...(url ? [{ type: "Action.OpenUrl", title: copy.open, url }] : []),
  ];
  let short = body.cut || !!diff?.cut || people.cut;
  const size = () => sentBytes(teamsMessage(main, actions));
  for (const [i, file] of files.entries()) {
    const id = `file-${i}`;
    const blocks = file.text === null ? [run(`${file.path}\n${copy.notText}`)] : [
      { type: "ActionSet", actions: [{ type: "Action.ToggleVisibility", title: file.path, targetElements: [id] }] },
      { type: "Container", id, isVisible: false, items: [run(file.text, { fontType: "Monospace" })] },
    ];
    // A file is shown whole or named only: half a script would read as the whole one.
    if (size() + sentBytes(blocks) <= TEAMS_BYTES) main.push(...blocks);
    else {
      short = true;
      if (size() < TEAMS_BYTES + 2_000) main.push(run(file.path));
    }
  }
  if (short) main.push(run(copy.cut, { weight: "Bolder" }));
  return teamsMessage(main, actions);
}

export function teamsSettledSkillCard(item: SkillSubmissionSummary, locale: Locale, admin = true) {
  const copy = SKILL_REVIEW_COPY[locale];
  const { outcome, reason } = settled(item, locale, admin);
  return teamsMessage([
    run(copy.settledTitle(submitterName(item, locale)), { weight: "Bolder", size: "Medium" }),
    fact(copy.name, item.name), fact(copy.purpose, item.description),
    run(outcome, { weight: "Bolder" }),
    ...(reason ? [run(reason)] : []),
  ]);
}
