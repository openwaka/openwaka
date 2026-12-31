const HAN_START = /^\p{Script=Han}/u, HAN_END = /\p{Script=Han}$/u;

/**
 * Fills `{name}` placeholders. Unknown names stay as written. Chinese copy has a space beside a placeholder for a number
 * or a Latin name. Where the value begins or ends in Chinese itself, as a date does ("12 月 31 日"), that space goes.
 */
export function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/(\p{Script=Han} )?\{(\w+)\}( (?=\p{Script=Han}))?/gu, (match, before = "", key: string, after = "") => {
    if (!(key in values)) return match;
    const value = String(values[key]);
    return (HAN_START.test(value) ? before.trimEnd() : before) + value + (HAN_END.test(value) ? "" : after);
  });
}
