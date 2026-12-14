import { blockedHostname } from "@waka/connector-client/mcp";
import type { SandboxSession } from "eve/sandbox";

import { CALL_FAILED } from "./tool-support";
import { shellQuote } from "./workspace";

export type BrowserLocale = "zh" | "en" | "pt-BR";

/** What the driver reports about one element of the page. */
export type BrowserElement = {
  role: string;
  name: string;
  tag: string;
  type: string;
  ariaRole: string;
  text: string;
  label: string;
  fieldName: string;
  autocomplete: string;
  editable: boolean;
  href: string;
  inDialog: boolean;
  /** The hostname of the element's own frame. */
  site: string;
  form: { method: string; action: string; search: boolean; password: boolean } | null;
};

export type BrowserRisk = { kind: "delete" | "pay" | "send" | "publish" | "submit" | "change" | "confirm"; label: string; site: string };

export type BrowserRequest =
  | { action: "open"; url: string; locale?: string }
  | { action: "snapshot" | "screenshot" | "close" }
  | { action: "describe"; ref: string }
  | { action: "click"; ref: string; expect: BrowserElement; approved: boolean }
  | { action: "type"; ref: string; expect: BrowserElement; approved: boolean; text: string; submit: boolean };

class BrowserError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "BrowserError";
  }
}

export function browserEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.WAKA_BROWSER === "1";
}

/** Local development and e2e only, like WAKA_MCP_ALLOW_PRIVATE. */
export function browserAllowPrivate(env: NodeJS.ProcessEnv = process.env) {
  return env.WAKA_BROWSER_ALLOW_PRIVATE === "1";
}

/** The first check of a URL the model asks for. The in-sandbox proxy checks every request the page makes, after DNS. */
export function browserUrl(value: string, allowPrivate: boolean): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Pass an absolute http or https URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only http and https pages can be opened.");
  if (url.username || url.password) throw new Error("Do not put credentials in a URL. Ask the person to sign in themselves.");
  if (!allowPrivate && blockedHostname(url.hostname)) throw new Error("Private, local and internal addresses cannot be opened.");
  return url;
}

function words(value: string) {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function squash(value: string, limit = 80) {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length <= limit ? text : text.slice(0, limit - 1) + "…";
}

// Labels are matched after accents are removed. Words in ANYWHERE count in any position; words in LEADING only start a
// label, so "Save" and "Cancel order" ask but "Saved files", "Update log" and a bare "Cancel" do not.
const ANYWHERE: [BrowserRisk["kind"], RegExp][] = [
  ["delete", /\b(?:delete|remove|erase|destroy|discard|excluir|exclua|apagar|apague|remover|remova|deletar|descartar)\b|删除|移除|清空|注销|销毁/],
  ["pay", /\b(?:pay|purchase|buy|checkout|check out|place order|order now|donate|transfer|withdraw|refund|pagar|pague|comprar|compre|finalizar compra|fechar pedido|doar|transferir|sacar|reembolsar)\b|支付|付款|购买|下单|结算|充值|转账|提现|退款/],
  ["send", /\b(?:send|reply|forward|enviar|envie|responder|encaminhar)\b|发送|回复|转发/],
  ["submit", /\b(?:submit|submeter)\b|提交/],
  ["publish", /\b(?:publish|post|tweet|share|invite|publicar|publique|postar|poste|compartilhar|compartilhe|convidar|convide)\b|发布|发表|分享|邀请/],
  ["change", /\b(?:confirm|approve|reject|decline|revoke|grant|enable|disable|activate|deactivate|reset|unsubscribe|confirmar|confirme|aprovar|aprove|rejeitar|recusar|revogar|conceder|ativar|desativar|redefinir)\b|确认|确定|批准|同意|拒绝|驳回|撤销|授权|启用|停用|禁用|重置|解绑|退订/],
];
const LEADING: [BrowserRisk["kind"], RegExp][] = [
  ["pay", /^(?:subscribe|upgrade|assinar|assine)\b|^(?:订阅|升级|开通)/],
  ["change", /^(?:save|apply|update|change|accept|archive|restore|import|upload|connect|disconnect|cancel(?= \w)|turn (?:on|off)|sign(?! (?:in|out|up)\b)|salvar|salve|aplicar|aplique|atualizar|atualize|alterar|altere|mudar|aceitar|aceite|arquivar|restaurar|importar|carregar|conectar|desconectar|cancelar(?= \w))\b|^(?:保存|应用|更新|修改|更改|归档|恢复|导入|上传|连接|断开|开启|绑定)|^(?:关闭|取消)\S/],
];
// Generic answers inside a dialog usually confirm whatever the dialog asked.
const DIALOG = /^(?:ok|okay|yes|continue|proceed|done|finish|agree|i agree|sim|continuar|prosseguir|concluir|concordo)\b|^(?:好|好的|是|继续|完成)$/;

function textEntry(element: BrowserElement) {
  return element.editable || element.tag === "textarea" || element.tag === "select" ||
    (element.tag === "input" && !["button", "submit", "reset", "image", "checkbox", "radio"].includes(element.type));
}

function submitsForm(element: BrowserElement) {
  if (!element.form) return false;
  if (element.tag === "button") return element.type === "" || element.type === "submit";
  return element.tag === "input" && (element.type === "submit" || element.type === "image");
}

function searchForm(form: NonNullable<BrowserElement["form"]>) {
  return form.search || (form.method === "get" && !form.password);
}

function browserActionLabel(element: BrowserElement) {
  return squash(element.name || element.text || element.label || element.fieldName || element.role || element.tag);
}

/** A click that may submit, send, publish, pay, delete or change settings. */
export function clickRisk(element: BrowserElement): BrowserRisk | null {
  const risk = (kind: BrowserRisk["kind"]) => ({ kind, label: browserActionLabel(element), site: element.site });
  if (textEntry(element)) return null;
  const labels = [element.name, element.text, element.label].map(words).filter(Boolean);
  for (const [kind, pattern] of ANYWHERE) if (labels.some((label) => pattern.test(label))) return risk(kind);
  for (const [kind, pattern] of LEADING) if (labels.some((label) => pattern.test(label))) return risk(kind);
  if (element.role === "switch" || element.ariaRole === "switch") return risk("change");
  if (element.inDialog && labels.some((label) => DIALOG.test(label))) return risk("confirm");
  if (element.form && submitsForm(element) && !searchForm(element.form)) return risk("submit");
  return null;
}

/** Pressing Enter submits most fields; search boxes are the exception. */
export function typeRisk(element: BrowserElement, submit: boolean): BrowserRisk | null {
  if (!submit) return null;
  if (element.type === "search" || element.role === "searchbox" || (element.form && searchForm(element.form))) return null;
  if (!element.form && element.role === "combobox") return null;
  return { kind: "submit", label: browserActionLabel(element), site: element.site };
}

const SECRET_FIELD = /\b(?:pass(?:word|wd|code|phrase)?|pwd|pin|otp|2fa|mfa|totp|one time (?:code|password)|verification code|security code|auth(?:entication)? code|secret|token|api key|private key|cvv|cvc|csc|card number|credit card|ssn|senha|codigo de verificacao|codigo de seguranca|numero do cartao)\b|密码|口令|验证码|校验码|动态码|密钥|令牌|卡号|安全码/;

/** Password, one-time code, key and card fields. The person fills these in themselves. */
export function secretField(element: BrowserElement) {
  if (element.type === "password") return true;
  if (/\b(?:current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp)/.test(element.autocomplete)) return true;
  return SECRET_FIELD.test(words([element.name, element.label, element.fieldName.replace(/([a-z])([A-Z])/g, "$1 $2")].join(" ")));
}

const SECRET_TEXT = [
  /\b(?:sk|rk)[-_](?:live|test|proj|ant)?[-_]?[A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

/** Text shaped like an API key, access token or private key. */
export function secretText(text: string) {
  return SECRET_TEXT.some((pattern) => pattern.test(text));
}

/** The approved label and site must still describe the element, so an approval cannot be reused on another one. */
export function sameAction(confirm: { label: string; site: string }, element: BrowserElement) {
  return squash(confirm.label) === browserActionLabel(element) && confirm.site.trim().toLowerCase() === element.site.toLowerCase();
}

/** The approval card for a click, or for typing when text is given. */
export function browserPrompt(input: { confirm: { label: string; site: string }; text?: string; submit?: boolean; language?: BrowserLocale }) {
  const label = squash(input.confirm.label);
  const site = squash(input.confirm.site, 120);
  const text = input.text === undefined ? undefined : squash(input.text, 200);
  if (input.language === "zh") {
    if (text === undefined) return `在浏览器中点击 ${site} 上的「${label}」？`;
    return `在浏览器中向 ${site} 的「${label}」输入以下内容${input.submit ? "并按回车" : ""}？\n「${text}」`;
  }
  if (input.language === "pt-BR") {
    if (text === undefined) return `No navegador, clicar em "${label}" em ${site}?`;
    return `No navegador, digitar em "${label}" em ${site}${input.submit ? " e pressionar Enter" : ""}?\n"${text}"`;
  }
  if (text === undefined) return `In the browser, click "${label}" on ${site}?`;
  return `In the browser, type into "${label}" on ${site}${input.submit ? " and press Enter" : ""}?\n"${text}"`;
}

const DRIVER = "/opt/waka-browser/driver.mjs";

/** One driver call. The driver runs as waka-browser, so the agent's shell cannot read the browser profile. */
export async function runBrowser(
  sandbox: Pick<SandboxSession, "run">,
  request: BrowserRequest,
  options: { allowPrivate: boolean; signal?: AbortSignal },
): Promise<Record<string, unknown>> {
  const payload = Buffer.from(JSON.stringify({ ...request, allowPrivate: options.allowPrivate })).toString("base64");
  const result = await sandbox.run({ command: `sudo -n -u waka-browser -- node ${DRIVER} ${shellQuote(payload)}`, signal: options.signal });
  let reply: { ok?: boolean; result?: Record<string, unknown>; error?: { code?: string; message?: string } } | null = null;
  try {
    reply = JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "");
  } catch {
    reply = null;
  }
  if (!reply || typeof reply !== "object") {
    if (/unknown user|Cannot find module|ERR_MODULE_NOT_FOUND/.test(result.stderr)) {
      throw new Error("This sandbox has no browser. Sessions that started before the browser was added to the sandbox template keep their old sandbox; start a new chat.");
    }
    throw new Error(`The browser did not respond. ${CALL_FAILED}`);
  }
  if (!reply.ok || !reply.result) throw new BrowserError(reply.error?.code ?? "failed", reply.error?.message ?? "The browser call failed.");
  return reply.result;
}
