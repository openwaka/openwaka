import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { ASAAS_ENVIRONMENTS } from "./client";

/**
 * A local stand-in for the Asaas API, for tests only. Paths, fields, status names and error bodies are copied from
 * https://docs.asaas.com. It proves how Waka behaves, not how Asaas does.
 */
// The key is sealed with this in tests.
process.env.CHANNEL_SECRET_KEY ??= "asaas-tests-channel-secret";
export const FAKE_KEY = "$aact_hmlg_fake-key-for-tests-only";
/** Well-known example numbers with valid check digits, not real people or companies. */
export const FAKE_CPF = "123.456.789-09";
export const FAKE_CNPJ = "11222333000181";

type Row = Record<string, unknown> & { id: string; deleted: boolean };
type Fault = "drop_before" | "drop_after" | "error_after" | "reject" | "slow_index";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** Lists that a key made with withdrawals off may not read. */
export const FAKE_MONEY_OUT = ["/transfers", "/pix/transactions", "/bill", "/mobilePhoneRecharges"];

export async function fakeAsaas({ key = FAKE_KEY, forbidden = FAKE_MONEY_OUT }: { key?: string; forbidden?: string[] } = {}) {
  const customers: Row[] = [];
  const payments: Row[] = [];
  const requests: { method: string; path: string; query: URLSearchParams; body?: Record<string, unknown> }[] = [];
  const faults = new Map<string, Fault>();
  const state = { forbidden, key, pixKey: true, account: { status: "APPROVED", personType: "JURIDICA", cpfCnpj: FAKE_CNPJ, name: "Loja Teste", companyName: "Loja Teste Ltda", tradingName: null as string | null } };
  let count = 0;

  const read = async (request: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    return chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown> : undefined;
  };
  const failure = (status: number, code: string, description: string) => ({ status, body: { errors: [{ code, description }] } });
  const list = (rows: Row[], query: URLSearchParams, filters: string[]) => {
    const offset = Number(query.get("offset") ?? 0);
    const limit = Number(query.get("limit") ?? 10);
    const found = rows.filter(row => !row.deleted && filters.every(name => {
      const wanted = query.get(name);
      if (wanted === null) return true;
      const range = /^(\w+)\[(ge|le)\]$/.exec(name);
      if (range) return range[2] === "ge" ? String(row[range[1]]) >= wanted : String(row[range[1]]) <= wanted;
      return name === "name" ? String(row.name).toLowerCase().includes(wanted.toLowerCase()) : row[name] === wanted;
    })).reverse();
    return { status: 200, body: { object: "list", hasMore: found.length > offset + limit, totalCount: found.length, limit, offset, data: found.slice(offset, offset + limit) } };
  };

  function answer(method: string, path: string, query: URLSearchParams, body?: Record<string, unknown>) {
    if (state.forbidden.some(prefix => path.startsWith(prefix))) return failure(403, "insufficient_permission", "A chave de API fornecida não possui permissão para realizar essa operação.");
    if (method === "GET" && body) return failure(403, "forbidden", "GET com body");
    if (path === "/myAccount/commercialInfo/") return { status: 200, body: state.account };
    if (FAKE_MONEY_OUT.includes(path)) return { status: 200, body: { object: "list", hasMore: false, data: [] } };
    const [, resource, id, action] = path.split("/");
    if (resource === "customers") {
      if (method === "GET") {
        if (!id) return list(customers, query, ["name", "cpfCnpj"]);
        const row = customers.find(item => item.id === id);
        return row ? { status: 200, body: row } : { status: 404, body: undefined };
      }
      if (!body?.name || !body.cpfCnpj) return failure(400, "invalid_value", "O CPF/CNPJ informado é inválido.");
      const row: Row = { object: "customer", id: `cus_${String(++count).padStart(12, "0")}`, email: null, phone: null, mobilePhone: null, notificationDisabled: false, ...body, deleted: false };
      customers.push(row);
      return { status: 200, body: row };
    }
    if (resource === "payments") {
      if (method === "GET" && !id) {
        const hidden = faults.get("GET /payments") === "slow_index";
        return list(hidden && query.has("externalReference") ? [] : payments, query,
          ["customer", "billingType", "status", "externalReference", "dateCreated[ge]", "dateCreated[le]", "dueDate[ge]", "dueDate[le]"]);
      }
      if (method === "POST") {
        if (typeof body?.value !== "number" || !customers.some(item => item.id === body.customer)) return failure(400, "invalid_value", "Valor inválido.");
        const row: Row = {
          object: "payment", id: `pay_${String(++count).padStart(12, "0")}`, dateCreated: new Date().toISOString().slice(0, 10), status: "PENDING",
          paymentDate: null, clientPaymentDate: null, subscription: null, installment: null, ...body, invoiceUrl: `https://sandbox.asaas.com/i/${count}`, deleted: false,
        };
        payments.push(row);
        return { status: 200, body: row };
      }
      const row = payments.find(item => item.id === id);
      if (!row) return { status: 404, body: undefined };
      if (method === "DELETE") {
        if (row.status !== "PENDING" && row.status !== "OVERDUE") return failure(400, "invalid_action", `A cobrança [${row.id}] não pode ser removida: Só é possível remover cobranças pendentes ou vencidas.`);
        // As in the sandbox: the charge keeps its status and can still be read by ID, but a search no longer finds it.
        row.deleted = true;
        return { status: 200, body: { deleted: true, id: row.id } };
      }
      if (action === "pixQrCode" && !state.pixKey) return failure(400, "invalid_action", "Você não possui uma chave Pix cadastrada para recebimentos de cobranças via Pix.");
      if (action === "pixQrCode") return { status: 200, body: { encodedImage: PNG, payload: `00020101021226FAKE-PIX-${row.id}`, expirationDate: `${row.dueDate} 23:59:59`, description: row.description } };
      return { status: 200, body: row };
    }
    return { status: 404, body: undefined };
  }

  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, "http://fake");
    const path = url.pathname.replace(/^\/v3/, "");
    const body = await read(request);
    requests.push({ method: request.method!, path, query: url.searchParams, body });
    const name = `${request.method} ${/^\/payments\/[^/]+$/.test(path) ? "/payments/:id" : path.endsWith("/pixQrCode") ? "/pixQrCode" : path}`;
    const fault = faults.get(name);
    if (fault && fault !== "slow_index") faults.delete(name);
    if (fault === "drop_before") return void request.socket.destroy();
    const { access_token: token, "user-agent": agent } = request.headers;
    const result = !agent ? failure(400, "user_agent_not_found", "User-Agent")
      : token !== state.key ? failure(401, "invalid_access_token", "A chave de API fornecida é inválida")
      : fault === "reject" ? failure(400, "invalid_value", `O CPF/CNPJ ${FAKE_CPF} informado é inválido.`)
      : answer(request.method!, path, url.searchParams, body);
    if (fault === "drop_after") return void request.socket.destroy();
    response.writeHead(fault === "error_after" ? 500 : result.status, { "content-type": "application/json" });
    response.end(result.body === undefined || fault === "error_after" ? "" : JSON.stringify(result.body));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // Production code has no setting for another host. Only the test process sends the documented hosts here.
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith(ASAAS_ENVIRONMENTS.production.url)) throw new Error("Tests must never call the production API");
    return realFetch(url.startsWith(ASAAS_ENVIRONMENTS.sandbox.url) ? url.replace(ASAAS_ENVIRONMENTS.sandbox.url, `${origin}/v3`) : input, init);
  };

  return {
    state, customers, payments, requests,
    /** The next matching request fails this way. `slow_index` stays: new charges do not appear in a search yet. */
    fail: (request: string, fault: Fault) => { faults.set(request, fault); },
    recover: () => faults.clear(),
    sent: (method: string, path: string) => requests.filter(item => item.method === method && item.path === path),
    async close() {
      globalThis.fetch = realFetch;
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}
