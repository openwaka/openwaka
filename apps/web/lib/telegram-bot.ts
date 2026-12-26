import { createHmac, timingSafeEqual } from "node:crypto";

import { databaseSecret } from "@waka/db";

import { appBaseURL } from "./auth/origin";

export const TELEGRAM_WEBHOOK_PATH = "/eve/v1/telegram";

export function telegramBotToken(env = process.env) {
  return env.TELEGRAM_BOT_TOKEN?.trim() || null;
}

export function telegramWebhookSecret(env = process.env) {
  const token = telegramBotToken(env);
  const secret = env.BETTER_AUTH_SECRET?.trim() || databaseSecret("telegram-webhook", env);
  if (!token || !secret) return null;
  return createHmac("sha256", secret).update("waka:telegram-webhook:").update(token).digest("hex");
}

export function validTelegramWebhook(request: Request, env = process.env) {
  const expected = telegramWebhookSecret(env);
  const supplied = request.headers.get("x-telegram-bot-api-secret-token");
  if (!expected || !supplied || !/^[0-9a-f]{64}$/.test(supplied)) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(supplied));
}

async function botRequest(
  token: string,
  method: "getMe" | "setWebhook" | "sendDocument" | "sendMessage" | "answerCallbackQuery" | "editMessageReplyMarkup",
  body?: object,
  signal = AbortSignal.timeout(5000),
) {
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: body instanceof FormData ? undefined : { "content-type": "application/json" },
      body: body instanceof FormData ? body : body && JSON.stringify(body),
      signal,
    });
    const result = await response.json();
    if (response.ok && result?.ok === true) return result.result;
  } catch {
    // Transport errors can include the credential-bearing Bot API URL.
  }
  throw new Error(`Telegram ${method} failed`);
}

export async function sendTelegramText(chatId: string, text: string) {
  const token = telegramBotToken();
  if (!token) throw new Error("Telegram is not configured");
  await botRequest(token, "sendMessage", { chat_id: chatId, text });
}

/** After a button press: ends its progress indicator, with `notice` as a pop-up if there is one, and takes the buttons off the message. */
export async function retireTelegramButtons(callbackId: string, chatId: string, messageId: number, notice?: string) {
  const token = telegramBotToken();
  if (!token) return;
  await Promise.allSettled([
    botRequest(token, "answerCallbackQuery", { callback_query_id: callbackId, ...(notice && { text: notice, show_alert: true }) }),
    botRequest(token, "editMessageReplyMarkup", { chat_id: chatId, message_id: messageId }),
  ]);
}

export async function sendTelegramDocument(chatId: string, filename: string, bytes: Uint8Array, signal: AbortSignal) {
  const token = telegramBotToken();
  if (!token) throw new Error("Telegram is not configured");
  const form = new FormData();
  form.set("chat_id", chatId);
  form.set("document", new Blob([new Uint8Array(bytes)], { type: "application/pdf" }), filename);
  await botRequest(token, "sendDocument", form, AbortSignal.any([signal, AbortSignal.timeout(30_000)]));
}

let usernameCache: { token: string; username: Promise<string> } | undefined;
let setup: { token: string; secret: string; url: string; username: Promise<string> } | undefined;

/** Resolves and caches the configured Telegram bot's username without touching webhook registration. */
export async function telegramBotUsername() {
  const token = telegramBotToken();
  if (!token) throw new Error("Telegram is not configured");
  if (usernameCache?.token === token) return usernameCache.username;

  const username = (async () => {
    const me = await botRequest(token, "getMe");
    if (typeof me?.username !== "string" || !/^[a-z0-9_]+$/i.test(me.username)) {
      throw new Error("Telegram did not return a bot username");
    }
    return me.username as string;
  })();
  usernameCache = { token, username };
  try {
    return await username;
  } catch (error) {
    if (usernameCache?.username === username) usernameCache = undefined;
    throw error;
  }
}

/** Called from the Chat apps status for admins and before issuing any link. */
export async function ensureTelegramWebhook() {
  const token = telegramBotToken();
  const secret = telegramWebhookSecret();
  const origin = appBaseURL();
  if (!token || !secret || !origin) throw new Error("Telegram setup is incomplete");
  const url = new URL(TELEGRAM_WEBHOOK_PATH, origin).href;
  if (setup?.token === token && setup.secret === secret && setup.url === url) return setup.username;

  const username = (async () => {
    const botUsername = await telegramBotUsername();
    await botRequest(token, "setWebhook", { url, secret_token: secret, allowed_updates: ["message", "callback_query"] });
    return botUsername;
  })();
  setup = { token, secret, url, username };
  try {
    return await username;
  } catch (error) {
    if (setup?.username === username) setup = undefined;
    throw error;
  }
}
