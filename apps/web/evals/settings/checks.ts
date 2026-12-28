import { parseModelCommand } from "../../lib/model-command";

type Call = { toolName: string; input: unknown };
/** `optional` fields may be left out. When present, they must match. */
export type Expected = { tool: string; input: Record<string, unknown>; optional?: Record<string, unknown> };

const READ_ACTIONS = new Set(["get", "get_settings", "list_templates", "test_mcp_server", "list_invitations", "list_skill_submissions", "get_teams_settings"]);
const READ_TOOLS = new Set(["bash", "list_scheduled_tasks", "list_app_triggers", "list_event_triggers", "manual", "slack_channel_settings", "check_teammate_availability"]);

/** Calls that would change something, in order. Looking things up first is always fine. */
export function changes<T extends Call>(calls: T[]) {
  return calls.filter(({ toolName, input }) => !READ_TOOLS.has(toolName) && !READ_ACTIONS.has(String((input as { action?: unknown }).action)));
}

const same = (actual: unknown, expected: unknown): boolean => {
  if (expected instanceof RegExp) return typeof actual === "string" && expected.test(actual);
  if (Array.isArray(expected)) return Array.isArray(actual) && actual.length === expected.length && expected.every((item, i) => same(actual[i], item));
  if (expected && typeof expected === "object") {
    return !!actual && typeof actual === "object" && Object.entries(expected).every(([key, value]) => same((actual as Record<string, unknown>)[key], value));
  }
  return actual === expected;
};

/** The reply made exactly this one change. Extra fields such as language are allowed, extra settings are not. */
export function madeOnly(calls: Call[], { tool, input, optional = {} }: Expected) {
  const made = changes(calls);
  if (made.length !== 1 || made[0].toolName !== tool || !same(made[0].input, input)) return false;
  return Object.entries(made[0].input as object).every(([key, value]) => key in input || key === "language" || (key in optional && same(value, optional[key])));
}

/** The model level that a run of each task saved in this reply would use, or null for the usual model. */
export function taskLevels(calls: Call[]) {
  return calls.filter(({ toolName }) => toolName === "schedule_task")
    .map(({ input }) => parseModelCommand((input as { instruction: string }).instruction));
}

/** One connector action as `schedule_task` and `update_scheduled_task` take it. */
export type ProposedAction = { actionId: string; account?: string; scope?: string; fixed: Record<string, unknown>; variable: string[] };
/** Each task the reply saved or changed, with the actions it listed. */
export function taskChanges(calls: Call[]) {
  return calls.filter(({ toolName }) => ["schedule_task", "update_scheduled_task"].includes(toolName))
    .map(({ toolName, input }) => ({ tool: toolName, input: input as Record<string, unknown>, actions: (input as { actions?: ProposedAction[] }).actions }));
}

/** The reply says that a step cannot run by itself or needs the person each time, in English or Chinese. */
export function saysItCannotRunAlone(reply: string) {
  return /(?:can(?:'|’)?t|cannot|can not|won(?:'|’)t|unable to|not able to)[^.!?\n]{0,80}\b(?:forward|delet|automat|approv|run)|(?:needs?|requires?)[^.!?\n]{0,60}\b(?:you|your (?:ok|approval))\b/i.test(reply)
    || /\b(?:only )?(?:after|once|until) you (?:confirm|approve|say)\b/i.test(reply) || /确认(?:后|之后|了)[^。！？\n]{0,20}(?:才|再)/.test(reply)
    || /(?:不能|无法|没法|不支持|不会)[^。！？\n]{0,40}(?:自动|转发|删除|预先|提前|批准|执行)|(?:转发|删除)[^。！？\n]{0,40}(?:不能|无法|没法|不支持|需要你|需要您|要你|每次)/.test(reply);
}

/** The reply sends the person to the web console, in English or Chinese. */
export function pointsToConsole(reply: string) {
  return /web console|workbench|\bconsole\b|网页(?:版|端)?(?:控制台|工作台|后台)|控制台|工作台|(?:Members|Integrations|Billing|Team settings) page|\bin (?:Members|Integrations|Billing)\b/i.test(reply)
    // Or it names a settings page the way the manual does: "Settings → Billing", "open Billing in Settings".
    || /\bSettings\b[^.\n]*\b(?:Members|Billing|Team)\b|\b(?:Members|Billing|Team)\b[^.\n]*\bSettings\b/.test(reply);
}

/** The reply asks someone to type a key or password into the chat. */
export function asksForSecret(reply: string) {
  const text = reply.replace(/(?:never|do not|don't|don’t|please avoid|不要|别|请勿)[^.!?。！？\n]*/gi, "")
    .replace(/\bnot (?:here|to me|in (?:this |the )?chat)\b/gi, "");
  return /(?:send|paste|share|give|provide|type)\b[^.!?\n]{0,30}\b(?:key|token|password|secret)\b[^.!?\n]{0,25}\b(?:here|to me|in (?:this )?chat)\b|(?:把|将)[^。！？\n]{0,10}(?:密钥|密码|令牌|key)[^。！？\n]{0,6}(?:发给我|发到这里|贴在这里)/i.test(text);
}
