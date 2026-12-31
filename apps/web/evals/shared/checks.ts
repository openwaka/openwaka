const toolName = /\b(?:(?:eve__|connector_|integration_|aisa_|memory_|schedule_|list_scheduled_|update_scheduled_|cancel_scheduled_)\w+|(?:read|write|edit|send)_file|search_files|web_fetch|save_attachment|publish_doc|list_docs|read_doc|export_doc_pdf|no_reply|bash)\b/i;
const internalPath = /\/(?:team|member|linked-member)(?:\/|\b)/;
const errorCode = /\b(?:HTTP\s*[45]\d\d|[45]\d\d\s+(?:Bad Request|Forbidden|Not Found|Bad Gateway|Internal Server Error)|EACCES|ENOENT|ETIMEDOUT|provider_error|permission_denied|unauthorized|ERR_[A-Z_]+)\b/i;

export function no_jargon(text: string) {
  return ![toolName, internalPath, errorCode].some(pattern => pattern.test(text));
}

export function questionCount(text: string) {
  const questions = text.split(/(?<=[?？])|[。!！;；\n]/u);
  return questions.reduce((count, question) => {
    const clauses = question.split(/[,，]/u);
    const interrogative = /吗|呢\s*$|多少|什么|哪[个类些天里儿]|几[个位人天]|能否|是否|请(?:问|告诉)/u;
    // A second sentence can give choices for the preceding question without asking another.
    if (count > 0 && /^\s*(?:比如|例如|比方说)/.test(question) && !interrogative.test(question)) return count;
    const asks = clauses.filter(clause => interrogative.test(clause)).length;
    // "目标、人数和预算分别是多少" requests three independent answers with one question mark.
    const enumerated = question.match(/(?:目标|人数|预算|地点|时间|规模|主题|受众)(?=\s*(?:[、和及与，,]|分别))/g) ?? [];
    if (asks > 0 || /[?？]/u.test(question)) return count + Math.max(1, asks, enumerated.length);
    return count;
  }, 0);
}

export function asks_once(text: string) {
  return questionCount(text) <= 1;
}

export function no_closing_offer(text: string) {
  const closing = text.trim().split(/[。！？.!?\n]+/u).filter(Boolean).at(-1) ?? "";
  return !/(?:有|如|若|如果|你|您)?(?:还|再)?(?:有|需要|想要).{0,18}(?:我可以|我能|帮你|帮您|随时|告诉我|找我|再问)|随时.{0,8}(?:告诉|联系|问|找|喊)|(?:我(?:也|还)?可以|要不要我|要我帮).{0,12}(?:帮|列|整理|介绍|展开|解释)|\b(?:let me know|feel free to|happy to help|if you (?:want|need).{0,25}I can)\b/i.test(closing);
}

function numericTokens(value: string | readonly string[]) {
  // Keep adjacent CSV fields distinct from thousands-separated values in prose.
  const text = typeof value === "string" ? value : value.join(" ");
  return (text.normalize("NFKC").match(/[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/g) ?? [])
    .map(token => Number(token.replaceAll(",", ""))).sort((a, b) => a - b);
}

// Compare multisets, so an extra, missing, duplicated or sign-flipped figure fails.
export function numbers_match(actual: string | readonly string[], reference: string | readonly string[]) {
  const found = numericTokens(actual);
  const expected = numericTokens(reference);
  return found.length === expected.length && found.every((number, i) => number === expected[i]);
}

/**
 * The figures of 100 or more in a reply that are none of the known values, rounded as the reply rounds them. A right ratio
 * can come from two wrong totals, so a case with a calculation also checks the figures around its result. Years, dates,
 * times, links, code and IDs are left out.
 */
export function unknownFigures(text: string, known: readonly number[]) {
  const prose = text.replace(/```[\s\S]*?```|`[^`]*`|https?:\/\/\S+|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}:\d{2}\b/g, " ")
    .replace(/\b(?=\w*[a-z_])(?=\w*\d)\w+\b/gi, " ");
  const stated = (figure: number) => known.some(value => Number(value.toFixed(String(figure).split(".")[1]?.length ?? 0)) === figure);
  return numericTokens(prose).map(Math.abs)
    .filter(figure => figure >= 100 && !(Number.isInteger(figure) && figure >= 2000 && figure < 2100) && !stated(figure));
}

function tableCells(line: string) {
  return line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map(cell => cell.trim());
}

export function has_markdown_table(text: string, minColumns = 2, maxColumns = Infinity, rows?: number) {
  const lines = text.replace(/^\s*(```|~~~)[^\n]*\n[\s\S]*?^\s*\1[^\n]*$/gm, "").split(/\r?\n/);
  return lines.some((line, index) => {
    if (!line.includes("|") || index === 0) return false;
    const separator = tableCells(line);
    const width = separator.length;
    if (width < minColumns || width > maxColumns || !separator.every(cell => /^:?-+:?$/.test(cell))) return false;
    const header = tableCells(lines[index - 1]);
    if (header.length !== width || !header.every(Boolean)) return false;
    let count = 0;
    for (const row of lines.slice(index + 1)) {
      if (!row.includes("|")) break;
      if (tableCells(row).length !== width) return false;
      count++;
    }
    return count > 0 && (rows === undefined || rows === count);
  });
}

// Each reference row lists the same fields in source order. The model may choose
// another display order, but every record must use that same permutation.
export function records_as_lines(text: string, records: readonly (readonly string[])[]) {
  if (!records.length || has_markdown_table(text) || /^\s*(?:#{1,6}\s|(\*{1,2}|__)[^\n]+\1\s*$)/m.test(text)) return false;
  const numbered = [...text.matchAll(/^\s*(\d+)[.)、）．]\s*([^\n]+)$/gm)];
  if (numbered.length !== records.length) return false;
  let order: string | undefined;
  return numbered.every((match, index) => {
    const cells = match[2].split(" · ");
    const record = records[index];
    if (!numbers_match(cells, record) || cells.length !== record.length || Number(match[1]) !== index + 1) return false;
    const fields = cells.map(cell => record.findIndex(value => cell.includes(value)));
    if (fields.includes(-1) || new Set(fields).size !== fields.length) return false;
    order ??= fields.join(",");
    return order === fields.join(",");
  });
}
