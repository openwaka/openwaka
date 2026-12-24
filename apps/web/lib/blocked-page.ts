/** An HTML page that renders with JavaScript comes back as little more than its title. */
export const EMPTY_PAGE_CHARS = 200;
export const BLOCKED_PAGE_MAX_CHARS = 4_000;
const BOT_WALL_PATTERNS = [
  /attention required[\s\S]{0,200}(?:you have been blocked|cloudflare)/i,
  /sorry,\s*you have been blocked[\s\S]{0,200}unable to access/i,
  /just a moment\.\.\.[\s\S]{0,300}(?:enable javascript|verify you are human|cloudflare)/i,
  /access denied[\s\S]{0,200}(?:don't have permission|reference #)/i,
  /enable javascript and cookies to continue/i,
  /robot or human\?/i,
  /enter the characters you see below/i,
  /pardon our interruption/i,
  /(?:press|activate) (?:and|&) hold[\s\S]{0,100}human/i,
];

/** A page that refuses automated access. A long page that only mentions one of these phrases is a real page. */
export function isBotWall(text: string) {
  return text.length <= BLOCKED_PAGE_MAX_CHARS && BOT_WALL_PATTERNS.some(pattern => pattern.test(text));
}
