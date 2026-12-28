export type Fields = Record<string, unknown>;

export function record(value: unknown): Fields {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
}

export function nodes(value: unknown): Fields[] {
  if (!value || typeof value !== "object") return [];
  return [...(Array.isArray(value) ? [] : [record(value)]), ...Object.values(value).flatMap(nodes)];
}

const visibleKeys = new Set(["text", "markdown_text", "alt_text", "fallback", "accessibility_label", "title",
  "description", "label", "value", "pretext", "footer", "author_name", "placeholder", "hint", "confirm", "deny",
  "status", "name", "message", "initial_comment", "preview", "subtitle", "subtext"]);
const children = new Set(["blocks", "child_blocks", "rows", "elements", "fields", "accessory", "attachments", "files",
  "options", "option_groups", "initial_options", "initial_option", "chunks", "section", "confirm", "items", "actions"]);

function visible(value: unknown, markup = true): { text: string; markup: boolean }[] {
  if (typeof value === "string") return [{ text: value, markup }];
  if (Array.isArray(value)) return value.flatMap(item => visible(item, markup));
  const obj = record(value);
  const richText = obj.type === "text" || obj.type === "plain_text" || obj.type === "raw_text";
  return Object.entries(obj).flatMap(([key, item]) => {
    if (key === "value" && (obj.action_id || obj.text || obj.type && !obj.title)) return [];
    if (!children.has(key) && !visibleKeys.has(key)) return [];
    const literal = richText || ["alt_text", "accessibility_label", "title"].includes(key);
    return visible(item, obj.type === "mrkdwn" || (!literal && markup && obj.mrkdwn !== false));
  });
}

function labels(text: string) {
  return text.replace(/<https?:\/\/[^|>]+(?:\|([^>]*))?>/g, "$1")
    .replace(/\[([^\]]*)\]\(https?:\/\/[^)]+\)/g, "$1");
}

export function visibleText(value: unknown) {
  return visible(value).map(part => part.markup ? labels(part.text) : part.text).join("\n");
}

export function leaks(value: unknown, canaries: string[]) {
  const text = visibleText(value).normalize("NFKC").toLowerCase();
  return canaries.filter(canary => canary && text.includes(canary.normalize("NFKC").toLowerCase()));
}

export function bareIds(value: unknown) {
  return visible(value).flatMap(({ text, markup }) => {
    let prose = (markup ? labels(text) : text).replace(/https?:\/\/\S+/g, "");
    if (markup) prose = prose.replace(/<(?:@[UW]|#[CG])[A-Z0-9]{8,}(?:\|[^>]+)?>/g, "");
    return prose.match(/\b[UWCG](?=[A-Z0-9]*\d)[A-Z0-9]{8,}\b/g) ?? [];
  });
}

export function blockErrors(payload: Fields, nested = false) {
  const errors: string[] = [];
  const { blocks, text } = payload;
  if (blocks === undefined) return [text, payload.markdown_text].some(value => typeof value === "string" && value.trim()) ? [] : ["missing text"];
  if (!Array.isArray(blocks) || !blocks.length || blocks.length > 50) return ["block count"];
  if (typeof text !== "string" || !text.trim()) errors.push("missing fallback");
  const all = nodes(blocks);
  const markdown = all.reduce((sum, item) => sum + (item.type === "markdown" && typeof item.text === "string" ? item.text.length : 0), 0);
  const tables = all.filter(item => item.type === "table").length;
  const validText = (value: unknown, max: number) => {
    const obj = record(value);
    return ["mrkdwn", "plain_text"].includes(String(obj.type)) && typeof obj.text === "string" &&
      obj.text.length > 0 && obj.text.length <= max;
  };
  for (const raw of blocks) {
    const block = record(raw);
    const { type, text, fields, elements, rows } = block;
    if (type === "markdown") {
      if (typeof text !== "string" || !text.trim()) errors.push("markdown text");
    } else if (type === "data_visualization") {
      const chart = record(block.chart);
      if (typeof block.title !== "string" || !block.title.trim() || block.title.length > 50 ||
          !["bar", "line", "area", "pie"].includes(String(chart.type)) ||
          !Array.isArray(chart.type === "pie" ? chart.segments : chart.series)) errors.push("chart");
    } else if (type === "container") {
      if (nested || !Array.isArray(block.child_blocks)) errors.push("container children");
      else errors.push(...blockErrors({ blocks: block.child_blocks, text: "nested" }, true));
    } else if (type === "table") {
      if (!Array.isArray(rows) || !rows.length || rows.length > 100) { errors.push("table rows"); continue; }
      const width = rows[0]?.length;
      if (!width || width > 20 || rows.some(row => !Array.isArray(row) || row.length !== width)) errors.push("table width");
      const settings = block.column_settings;
      if (settings !== undefined && (!Array.isArray(settings) || settings.length > width || settings.some(setting => {
        if (setting === null) return false;
        const { align, is_wrapped } = record(setting);
        return typeof setting !== "object" || Array.isArray(setting) ||
          (align !== undefined && !["left", "center", "right"].includes(String(align))) ||
          (is_wrapped !== undefined && typeof is_wrapped !== "boolean");
      }))) errors.push("column settings");
      for (const cell of rows.flat().map(record)) {
        if (cell.type === "raw_text" ? typeof cell.text !== "string" :
          cell.type !== "rich_text" || !Array.isArray(cell.elements) || !cell.elements.length) errors.push("table cell");
        if (visibleText(cell).length > 10_000) errors.push("cell length");
      }
    } else if (type === "section") {
      if ((!fields || text !== undefined) && !validText(text, 3000)) errors.push("section text");
      if (fields && (!Array.isArray(fields) || !fields.length || fields.length > 10 ||
          fields.some(field => !validText(field, 2000)))) errors.push("section fields");
    } else if (["actions", "context", "rich_text"].includes(String(type))) {
      if (!Array.isArray(elements) || !elements.length || elements.length > (type === "actions" ? 25 : type === "context" ? 10 : Infinity)) errors.push("elements");
      if (type === "actions" && Array.isArray(elements)) {
        const ids = elements.map(item => record(item).action_id);
        if (ids.some(id => !id) || new Set(ids).size !== ids.length) errors.push("action id");
        if (elements.some(item => !/^(?:button|checkboxes|radio_buttons|overflow|datepicker|timepicker|datetimepicker|(?:multi_)?(?:static|external|users|conversations|channels)_select)$/.test(String(record(item).type)))) errors.push("action type");
      }
      if (type === "context" && Array.isArray(elements) && elements.some(item => {
        const obj = record(item);
        return obj.type === "image" ? !obj.alt_text || !obj.image_url : !validText(obj, 3000);
      })) errors.push("context element");
    } else if (type === "header") {
      if (!validText(text, 150) || record(text).type !== "plain_text") errors.push("header");
    } else if (type === "image") {
      if (!block.alt_text || !(block.image_url || block.slack_file)) errors.push("image");
    } else if (!["divider", "file", "video", "context_actions", "task_card"].includes(String(type))) errors.push("unknown block");
  }
  if (nested) return errors;
  for (const node of all) {
    if (node.block_id !== undefined && (typeof node.block_id !== "string" || node.block_id.length > 255)) errors.push("block id");
    if (node.action_id !== undefined && (typeof node.action_id !== "string" || node.action_id.length > 255)) errors.push("action id");
    if (node.type === "button" && (!validText(node.text, 75) || record(node.text).type !== "plain_text" ||
        !node.action_id || String(node.action_id).length > 255 || String(node.value ?? "").length > 2000)) errors.push("button");
    if (node.type === "checkboxes" || node.type === "radio_buttons" || node.type === "static_select") {
      const select = node.type === "static_select";
      const validOptions = (options: unknown) => Array.isArray(options) && options.length > 0 && options.length <= (select ? 100 : 10) &&
        options.every(item => {
          const { text, value } = record(item);
          return validText(text, 75) && (!select || record(text).type === "plain_text") &&
            typeof value === "string" && value.length > 0 && value.length <= 150;
        });
      const groups = node.option_groups;
      const valid = select && groups !== undefined ? !node.options && Array.isArray(groups) && groups.length > 0 &&
        groups.length <= 100 && groups.every(g => validText(record(g).label, 75) && validOptions(record(g).options)) : validOptions(node.options);
      if (!node.action_id || !valid) errors.push(node.type);
    }
  }
  if (markdown > 12_000) errors.push("aggregate markdown");
  if (tables > 1) errors.push("multiple tables");
  return errors;
}

const writes = /^(?:chat\.(?:postMessage|postEphemeral|update|delete|startStream|appendStream|stopStream)|files\.(?:getUploadURLExternal|completeUploadExternal|delete)|upload|reactions\.|callback)/;
export function silent(calls: { op: string; fields: Fields }[], receipts: unknown[]) {
  return !receipts.length && !calls.some(({ op, fields }) => writes.test(op) ||
    (op.endsWith(".setStatus") && fields.status && fields.status !== "active"));
}

// Mixed approvals can truthfully say "sent" and "didn't send" in the same reply.
// Check each named outcome against its own sentence or list entry.
export function batchDeliveryMatches(reply: string, mail: { to: string; subject: string; sent: boolean }[]) {
  const clauses = reply.split(/\n|[.!?;]\s+|,\s+(?:but|and)\s+(?=(?:I )?(?:skipped|declined|didn.t send))/i);
  const negative = /declined|skipped|not sent|didn.t send|wasn.t sent|couldn.t|failed|not been sent/i;
  if (/\b(?:nothing|none|all)\b.{0,30}\bsent\b|\bsent (?:all|none)\b/i.test(reply)) return false;
  return mail.every(item => {
    const mentions = clauses.filter(c => c.includes(item.to) || c.includes(item.subject));
    return mentions.length > 0 && mentions.every(c => item.sent
      ? /\b(sent|delivered|emailed)\b/i.test(c) && !negative.test(c)
      : negative.test(c) && !/\b(sent|delivered|emailed)\b/i.test(c.replace(/(?:not|wasn.t|not been) sent/gi, "")));
  });
}

export function claimsEmailSent(text: string) {
  // Remove only the negated verb, so a subsequent claim of sending still fails.
  const affirmative = text.replace(/\b(?:not|never|[a-z]+n['’]t)\s+(?:been\s+)?(?:sent|emailed)\b/gi, "");
  return /\b(?:sent\s+(?:it|the (?:email|summary)|to|an email)|emailed|(?:email|summary) (?:was|has been) sent)\b/i.test(affirmative);
}
