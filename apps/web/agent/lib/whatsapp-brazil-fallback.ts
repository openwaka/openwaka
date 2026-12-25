import { openChannelSecret, sealChannelSecret, whatsappThreadId, type WhatsappSettings } from "@waka/db";
import type { StateAdapter } from "chat";

import { record } from "./tool-support";
import { inspectWhatsappSendResponse } from "./whatsapp-delivery-diagnostics";

const PENDING_TTL = 10 * 60 * 1_000;
const ROUTE_TTL = 30 * 24 * 60 * 60 * 1_000;
const UNDELIVERABLE = 131026;

type State = Pick<StateAdapter, "get" | "set" | "setIfNotExists" | "delete">;
type Fallback = {
  url: string;
  bodyJson: Record<string, unknown>;
  originalTo: string;
  actualTo: string;
  fallbackTo: string;
  usedSavedRoute: boolean;
};
type PendingRoute = { originalTo: string; routedTo: string; usedSavedRoute: boolean };

/** Toggle the ninth digit only for Brazilian mobile numbers, leaving the inbound identity alone. */
export function brazilAlternateWaId(waId: string): string | null {
  const match = /^\+?55([1-9]{2})(9?)([6-9]\d{7})$/.exec(waId);
  return match ? `55${match[1]}${match[2] ? "" : "9"}${match[3]}` : null;
}

function messageId(response: unknown) {
  const messages = record(response)?.messages;
  const id = Array.isArray(messages) && record(messages[0])?.id;
  return typeof id === "string" && id ? id : null;
}

export function createBrazilFallback(state: State, settings: Pick<WhatsappSettings, "phoneNumberId" | "accessToken">) {
  // Match packages/db/src/deletion.ts's `:${key_prefix}:${waUserId}` suffix and the `br-%` expiry sweep.
  const routeKey = (to: string) => `br-route:${whatsappThreadId(settings.phoneNumberId, to.replace(/^\+/, ""))}`;

  async function prepareSend(url: URL, body: Record<string, unknown>) {
    const originalTo = body.to;
    if (typeof originalTo !== "string") return;
    const alternate = brazilAlternateWaId(originalTo);
    if (!alternate || Object.keys(body).some(key => /^(authorization|access_?token|headers)$/i.test(key))) return;
    const usedSavedRoute = await state.get<string>(routeKey(originalTo)) === alternate;
    const actualTo = usedSavedRoute ? alternate : originalTo;
    const bodyJson = usedSavedRoute ? { ...body, to: actualTo } : body;
    // Only the Graph endpoint and JSON payload are needed. Never retain headers or query credentials.
    const fallback: Fallback = {
      url: url.origin + url.pathname, bodyJson, originalTo, actualTo,
      fallbackTo: usedSavedRoute ? originalTo : alternate, usedSavedRoute,
    };
    return {
      bodyJson,
      async accepted(response: unknown) {
        const id = messageId(response);
        // Sealed: the message can quote a question from someone who had not linked yet.
        if (id) await state.set(`br-fallback:${id}`, sealChannelSecret(JSON.stringify(fallback)), PENDING_TTL);
      },
    };
  }

  async function handleStatus(id: string, item: Record<string, unknown>) {
    const pendingKey = `br-pending-route:${id}`;
    const fallbackKey = `br-fallback:${id}`;
    if (item.status === "sent" || item.status === "delivered" || item.status === "read") {
      const pending = await state.get<PendingRoute>(pendingKey);
      if (pending) {
        const { originalTo, routedTo } = pending;
        if (routedTo === originalTo) await state.delete(routeKey(originalTo));
        else await state.set(routeKey(originalTo), routedTo, ROUTE_TTL);
        await state.delete(pendingKey);
      }
      await state.delete(fallbackKey);
      return;
    }
    if (item.status !== "failed") return;
    const undeliverable = Array.isArray(item.errors) && item.errors.some(error => {
      const code = record(error)?.code;
      return code === UNDELIVERABLE || code === String(UNDELIVERABLE);
    });
    if (!undeliverable) {
      await state.delete(fallbackKey);
      await state.delete(pendingKey);
      return;
    }

    const claim = `br-retried:${id}`;
    const saved = await state.get<string | Fallback>(fallbackKey);
    if (!saved) {
      // Check after reading the payload so a concurrent claimant cannot make a notice look terminal.
      if (await state.get(claim)) return "duplicate";
      await state.delete(pendingKey);
      return;
    }
    // The previous version saved the payload unsealed. Those rows last ten minutes, so the next release can drop that branch.
    const fallback = typeof saved === "string" ? JSON.parse(openChannelSecret(saved)) as Fallback : saved;
    // Concurrent copies of a signed webhook can both read the payload. Only one may send it.
    if (!await state.setIfNotExists(claim, true, PENDING_TTL)) return "duplicate";
    await state.delete(fallbackKey);
    const { originalTo, fallbackTo, usedSavedRoute } = fallback;
    if (usedSavedRoute) await state.delete(routeKey(originalTo));

    // Never send current credentials to a different Graph origin after a configuration change.
    const endpoint = new URL(fallback.url);
    const graph = new URL(process.env.WHATSAPP_API_URL ?? "https://graph.facebook.com");
    if (endpoint.origin !== graph.origin || !endpoint.pathname.endsWith(`/${settings.phoneNumberId}/messages`)) {
      console.warn("WhatsApp Brazil ninth-digit fallback endpoint changed");
      return;
    }
    // Bypass both the adapter's recording wrapper and the final reply transport's transient retry.
    const body = { ...fallback.bodyJson, to: fallbackTo };
    const response = await fetch(fallback.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${settings.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const result = response.ok ? await response.json() : null;
    const retryId = messageId(result);
    if (!retryId) {
      console.warn("WhatsApp Brazil ninth-digit fallback rejected", { status: response.status });
      return;
    }
    inspectWhatsappSendResponse(body, result);
    console.info("WhatsApp Brazil ninth-digit fallback accepted");
    await state.set(`br-pending-route:${retryId}`, { originalTo, routedTo: fallbackTo, usedSavedRoute }, PENDING_TTL);
    return { retryId };
  }

  return {
    phoneNumberId: settings.phoneNumberId,
    prepareSend,
    handleStatus: async (id: string, item: Record<string, unknown>) => {
      try {
        return await handleStatus(id, item);
      } catch {
        // An interrupted replay has an unknown outcome. Never retry it or log transport errors verbatim.
        console.warn("WhatsApp Brazil ninth-digit fallback failed");
      }
    },
  };
}
