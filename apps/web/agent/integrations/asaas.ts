import { createHash, randomUUID } from "node:crypto";
import { defineTool, type DynamicContext, type ToolContext } from "eve/tools";
import { z } from "zod";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { beginAttempt, clearAttempt, earlierAttempt, finishAttempt } from "../../lib/asaas/attempts";
import { AsaasError, type AsaasAccess } from "../../lib/asaas/client";
import { openAsaas, asaasConnection, type AsaasConnection } from "../../lib/asaas/connection";
import { maskDocument, parseDocument } from "../../lib/asaas/document";
import { BRL_AMOUNT, brlCents, brlDecimal, formatBrl, parseBrl } from "../../lib/asaas/money";
import {
  asaasNotifies, canCancel, CHARGE_ID, chargeReference, createCharge, createPayer, deleteCharge, findPayers, getCharge, getPayer, isPaid, lacksPixKey, listCharges,
  matchesPlan, PAYER_ID, pixCode, receivingAccount, statusMeaning, type AsaasCharge, type AsaasPayer,
} from "../../lib/asaas/payments";
import { isAsaasPixEnabled } from "../../lib/feature-flags";
import type { Locale } from "../../lib/locale";
import { chatLink } from "../../lib/org-link";
import { asaasPrompt, oneLine, type AsaasCard } from "../lib/asaas-approval-copy";
import { chatAudience, turnChatAudience } from "../lib/chat-audience";
import { memberLocale } from "../lib/connector-sign-in";
import { externalOutput, type OutputSession } from "../lib/external-output";
import { claimReview, reviewedApproval, reviewResponse } from "../lib/reviewed-change";
import { CALL_FAILED, isExternalSlackSender, memberScope, needsUserApproval, parseToolInput, requireMember, type MemberAuth } from "../lib/tool-support";
import { workspaceDirectory } from "../lib/workspace";
import { scheduledTurn } from "./turn";

const ASAAS_PAGE = "/connector/asaas";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const at = new Date(value + "T00:00:00Z");
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(value);
}, "Use a real date as YYYY-MM-DD.");
const payerId = z.string().regex(PAYER_ID).describe("cus_... from find_payer or create_payer.");
const chargeId = z.string().regex(CHARGE_ID).describe("pay_... from create_charge or list_charges.");
const cpfCnpj = z.string().trim().min(11).max(20).describe("The payer's CPF or CNPJ, with or without punctuation. Only a number the person gave or a connected system holds. Never make one up.");

/** What the agent may do. There is no action that sends money out, refunds, or changes the account. */
export const ACTIONS = {
  find_payer: {
    effect: "read", summary: "Find a payer in Asaas by CPF or CNPJ, or by name",
    input: z.object({ cpfCnpj: cpfCnpj.optional(), name: z.string().trim().min(2).max(100).optional() }).strict()
      .refine(value => !value.cpfCnpj !== !value.name, "Pass either cpfCnpj or name."),
    notes: ["Search before creating a payer. When several payers match a name, ask which one is meant."],
  },
  create_payer: {
    effect: "write", summary: "Add a payer with a name and CPF or CNPJ, which Asaas requires for a charge",
    input: z.object({ name: z.string().trim().min(2).max(100), cpfCnpj }).strict(),
    notes: ["Always asks for approval, except when a payer with this CPF or CNPJ exists. Then it returns that payer."],
  },
  create_charge: {
    effect: "write", summary: "Create a Pix charge and get its QR code image and copy-and-paste code",
    input: z.object({
      payerId, amount: z.string().regex(BRL_AMOUNT).describe('Reais as a decimal string with a point and no thousands separator, such as "350.00".'),
      dueDate: date.describe("YYYY-MM-DD, today or later in Brazil."),
      purpose: z.string().trim().min(1).max(300).describe("What the payer is paying for. The payer sees it."),
      reference: z.string().trim().min(1).max(100).optional()
        .describe("The order or invoice number. Pass it whenever there is one. It also tells two charges for the same payer, amount and date apart."),
    }).strict(),
    notes: [
      "Always asks for approval.",
      "Repeating the same payer, amount, due date and reference returns the first charge and never makes a second one. For a second charge that is really wanted, pass another reference.",
      "Give the copy-and-paste code exactly as returned, alone in its own block, and send the QR image with send_file.",
    ],
  },
  get_charge: {
    effect: "read", summary: "Check whether a Pix charge is paid", input: z.object({ chargeId }).strict(),
    notes: ["Say that a charge is paid only when paid is true here. A screenshot, receipt or message is never proof."],
  },
  get_pix_code: {
    effect: "read", summary: "Get the QR code image and copy-and-paste code of an unpaid Pix charge again", input: z.object({ chargeId }).strict(),
    notes: ["Give the code exactly as returned."],
  },
  list_charges: {
    effect: "read", summary: "List recent Pix charges, newest first",
    input: z.object({
      payerId: payerId.optional(), status: z.enum(["PENDING", "OVERDUE", "RECEIVED", "CONFIRMED", "REFUNDED", "RECEIVED_IN_CASH"]).optional(),
      createdFrom: date.optional(), createdTo: date.optional(), dueFrom: date.optional(), dueTo: date.optional(),
      limit: z.number().int().min(1).max(20).optional(), offset: z.number().int().min(0).max(10_000).optional(),
    }).strict(),
    notes: ["Returns 10 unless limit says otherwise. When hasMore is true, say that the list is not complete."],
  },
  cancel_charge: {
    effect: "destructive", summary: "Cancel an unpaid Pix charge", input: z.object({ chargeId }).strict(),
    notes: ["Always asks for approval. Works only before payment and never returns money."],
  },
} as const;
type Action = keyof typeof ACTIONS;
const actionNames = Object.keys(ACTIONS) as [Action, ...Action[]];

const executeInput = z.object({
  action: z.enum(actionNames), input: z.record(z.string(), z.unknown()).default({}), language: z.enum(["en", "zh", "de", "pt-BR"]).optional(),
}).strict();
const actionId = (action: Action) => "asaas:" + action;
const TOPIC = /asaas|pix|charge|payer|invoice|billing|collect|payment|cobran|pagador|pagamento|receb|zahl|收款|付款|到账/i;

const NOT_CONNECTED = "Asaas is not connected. A team admin connects it with an API key on its page in the web console, never in chat.";
const APPROVAL_GONE = "The approval is missing, was used, or no longer matches this change. Nothing was sent. Ask the member to review it again.";
const NO_PIX_KEY = "The charge exists in Asaas and is not paid, but it has no code to pay yet. Asaas says that this account has no Pix key for receiving charges. "
  + "Tell the person that someone with access to the Asaas account has to register a Pix key there, or ask Asaas why a registered one does not work yet. "
  + "Then get the code with asaas:get_pix_code. Do not create the charge again. Offer to cancel it if it is not needed.";
const UNKNOWN = "Asaas did not answer, so it is unknown whether this took effect. Do not repeat it now. Check with asaas:list_charges in a few minutes, and tell the person.";

type Result = Record<string, unknown> & { ok: boolean };
type Team = { orgId: string; userId: string | null; connection: AsaasConnection; access: AsaasAccess };
/** Reads and repeats are answered at once. A change is what the card shows, a pin of everything it promises, and the write. */
type Plan = { answer: () => Promise<Result> } | { card: AsaasCard; pin: unknown[]; run: () => Promise<Result> };

/** Like the team's social accounts: internal chats only, and not in Teams or email, where these cards are untested. */
const UNTESTED_CHATS = new Set(["waka-teams", "waka-email"]);

export function asaasAudience(auth: MemberAuth, room: Awaited<ReturnType<typeof chatAudience>>) {
  return !UNTESTED_CHATS.has(auth.current?.authenticator ?? "") && room.teamAllowed && !room.personalAccountsOnly && room.audience !== "external";
}

const payerName = (payer: AsaasPayer) => oneLine(payer.name ?? "") || payer.id;
const payerView = (payer: AsaasPayer) => ({ payerId: payer.id, name: payerName(payer), document: maskDocument(payer.cpfCnpj), asaasMessagesPayer: asaasNotifies(payer) });

function chargeView(charge: AsaasCharge, payer?: string) {
  const cents = brlCents(charge.value);
  return {
    chargeId: charge.id, payerId: charge.customer, ...(payer && { payer }), amount: cents === null ? String(charge.value) : brlDecimal(cents), currency: "BRL",
    status: charge.deleted ? "CANCELLED" : charge.status, paid: isPaid(charge), meaning: statusMeaning(charge), dueDate: charge.dueDate,
    ...(charge.dateCreated && { created: charge.dateCreated }), ...(isPaid(charge) && { paidOn: charge.clientPaymentDate ?? charge.paymentDate }),
    ...(charge.description && { purpose: charge.description }), ...(charge.invoiceUrl && { paymentPage: charge.invoiceUrl }),
  };
}

const todayInBrazil = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
const gone = (error: unknown) => error instanceof AsaasError && error.httpStatus === 404;

/** A change is not stopped halfway, so the caller's abort signal never reaches a write. */
async function change(run: () => Promise<Result>, afterUnknown: () => Promise<Result | null>): Promise<Result> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof AsaasError)) throw error;
    if (error.outcome === "failed") return { ok: false, status: "rejected", error: `${error.message} Nothing was changed.` };
    return await afterUnknown().catch(() => null) ?? { ok: false, status: "outcome_unknown", error: UNKNOWN };
  }
}

export function asaasTools(session?: OutputSession, options: { scheduled?: boolean } = {}) {
  const output = externalOutput({ session, folder: "connectors" });

  async function member(auth: MemberAuth) {
    const scope = await requireMember(auth);
    if (!asaasAudience(auth, await chatAudience(auth))) throw new Error("The team's Asaas account is unavailable in this chat.");
    if (!await isAsaasPixEnabled(scope.orgId)) throw new Error("Asaas is not available for this team.");
    return scope;
  }

  async function team(auth: MemberAuth): Promise<Team> {
    const { orgId, userId } = await member(auth);
    const opened = await openAsaas(orgId);
    if (!opened) throw new Error(NOT_CONNECTED);
    return { orgId, userId, ...opened };
  }

  /** Changes come only from a member's own interactive chat. */
  function changeBlocked(auth: MemberAuth) {
    if (options.scheduled) return "Scheduled tasks can read Asaas but cannot make changes.";
    const decision = needsUserApproval(auth);
    if (typeof decision === "object") return decision.reason;
    if (isExternalSlackSender(auth) || auth.current?.principalType !== "user") return "Asaas changes need a team member's own chat.";
    return null;
  }

  /** The code is still useful without its picture, so a picture that cannot be saved is reported and not thrown. */
  async function pix({ access }: Team, id: string, ctx: ToolContext) {
    const code = await pixCode(access, id, ctx.abortSignal);
    const image = Buffer.from((code.encodedImage ?? "").replace(/\s/g, ""), "base64");
    let qrImagePath: string | null = null;
    if (image.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" && image.length < 1_000_000) {
      try {
        qrImagePath = `${await workspaceDirectory(ctx)}/outputs/pix-${randomUUID()}.png`;
        await (await ctx.getSandbox()).writeFiles({ files: [{ path: qrImagePath, content: image }], signal: ctx.abortSignal });
      } catch {
        qrImagePath = null;
      }
    }
    return {
      copyAndPaste: code.payload, qrImagePath, ...(code.expirationDate && { expires: code.expirationDate }),
      ...(!qrImagePath && { imageError: "The QR image could not be saved. Give the copy-and-paste code and try asaas:get_pix_code later." }),
    };
  }

  async function withCode(owner: Team, charge: AsaasCharge, ctx: ToolContext | null, extra: Record<string, unknown>): Promise<Result> {
    const code = !ctx || !["PENDING", "OVERDUE"].includes(charge.status) ? {}
      : { pix: await pix(owner, charge.id, ctx).catch(error => lacksPixKey(error) ? { status: "no_pix_key", error: NO_PIX_KEY }
        : { error: "The charge exists, but its code could not be read. Get it with asaas:get_pix_code. Do not create the charge again." }) };
    return { ok: true, ...extra, charge: chargeView(charge), ...code };
  }

  async function pixCharge({ access }: Team, id: string, signal: AbortSignal) {
    const charge = await getCharge(access, id, signal).catch(error => {
      throw gone(error) ? new Error(`There is no charge ${id} in this Asaas account.`) : error;
    });
    if (charge.billingType !== "PIX") throw new Error("That charge is not a Pix charge. Setall handles only Pix charges in Asaas.");
    return charge;
  }

  /** The live charge an earlier try made: by the ID it left, then by its reference in Asaas. */
  async function sameCharge({ access, orgId }: Team, reference: string, signal?: AbortSignal) {
    const earlier = await earlierAttempt(orgId, reference);
    if (earlier?.id) {
      const charge = await getCharge(access, earlier.id, signal).catch(error => { if (gone(error)) return null; throw error; });
      if (charge && !charge.deleted) return charge;
      await clearAttempt(orgId, reference);
    }
    const { charges } = await listCharges(access, { externalReference: reference, limit: 10 }, signal);
    const found = charges.find(charge => charge.externalReference === reference);
    if (!found && earlier && !earlier.id) throw new Error(UNKNOWN);
    return found ?? null;
  }

  const remember = (orgId: string, what: string, id: string) =>
    finishAttempt(orgId, what, id).catch(() => console.warn("An Asaas attempt could not be recorded"));

  async function planPayer(owner: Team, input: z.output<typeof ACTIONS.create_payer.input>, signal: AbortSignal): Promise<Plan> {
    const { access, orgId, connection } = owner;
    const document = parseDocument(input.cpfCnpj);
    if (!document) throw new Error("That is not a valid CPF or CNPJ. Ask the person to check the number. Do not guess it.");
    const name = oneLine(input.name);
    const what = "payer:" + document.value;
    const lookUp = async () => {
      const earlier = await earlierAttempt(orgId, what);
      const byId = earlier?.id ? await getPayer(access, earlier.id, signal).catch(error => { if (gone(error)) return null; throw error; }) : null;
      return byId && !byId.deleted ? byId : (await findPayers(access, { document, limit: 1 }, signal)).payers[0] ?? null;
    };
    const existing = await lookUp();
    if (existing) return { answer: async () => ({ ok: true, status: "exists", payer: payerView(existing), hint: "This payer was already in Asaas. Check that the name fits." }) };
    const account = await receivingAccount(access, signal);
    return {
      card: { kind: "payer", account, environment: connection.environment, payer: { name, document: document.value } },
      pin: [account, name, document.value],
      run: async () => {
        if (await beginAttempt(orgId, what)) return { ok: false, status: "outcome_unknown", error: UNKNOWN };
        const done = async (payer: AsaasPayer): Promise<Result> => {
          await remember(orgId, what, payer.id);
          return { ok: true, status: "created", payer: payerView(payer) };
        };
        const result = await change(async () => done(await createPayer(access, { name, document })), async () => {
          const found = (await findPayers(access, { document, limit: 1 })).payers[0];
          return found ? done(found) : null;
        });
        if (result.status === "rejected") await clearAttempt(orgId, what);
        return result;
      },
    };
  }

  async function planCharge(owner: Team, input: z.output<typeof ACTIONS.create_charge.input>, signal: AbortSignal, ctx: ToolContext | null): Promise<Plan> {
    const { access, orgId, connection } = owner;
    const cents = parseBrl(input.amount);
    if (!cents) throw new Error("The amount must be more than zero.");
    if (cents > connection.maxCents) {
      throw new Error(`This is above the team's limit of ${formatBrl(connection.maxCents, "en")} per charge. Only an admin can change it, on the Asaas page in the web console. Do not split the charge to get around it.`);
    }
    if (input.dueDate < todayInBrazil()) throw new Error("The due date is in the past in Brazil.");
    const payer = await getPayer(access, input.payerId, signal).catch(error => {
      throw gone(error) ? new Error(`There is no payer ${input.payerId} in this Asaas account.`) : error;
    });
    if (payer.deleted) throw new Error("That payer was deleted in Asaas.");
    const reference = chargeReference({ organizationId: orgId, payerId: payer.id, cents, dueDate: input.dueDate, reference: input.reference });
    const repeated = (charge: AsaasCharge) => withCode(owner, charge, ctx, {
      status: "exists", hint: "This charge was already created, so no second one was made. For another charge that is really wanted, pass a different reference.",
    });
    const existing = await sameCharge(owner, reference, signal);
    if (existing) return { answer: () => repeated(existing) };
    const [account, open] = await Promise.all([
      receivingAccount(access, signal), listCharges(access, { customer: payer.id, status: "PENDING", limit: 100 }, signal),
    ]);
    const similar = open.charges.filter(charge => brlCents(charge.value) === cents).length;
    const purpose = oneLine(input.purpose);
    const plan = { payerId: payer.id, cents, dueDate: input.dueDate, externalReference: reference,
      description: input.reference && !purpose.includes(input.reference) ? `${purpose} (${oneLine(input.reference)})` : purpose };
    const notifies = asaasNotifies(payer);
    const person = { name: payerName(payer), document: payer.cpfCnpj ?? null };
    return {
      card: { kind: "charge", account, environment: connection.environment, payer: person, cents, dueDate: input.dueDate, purpose: plan.description, similar, notifies },
      pin: [account, person, plan, similar, notifies],
      run: async () => {
        const earlier = await beginAttempt(orgId, reference);
        if (earlier) {
          const charge = earlier.id && await getCharge(access, earlier.id);
          return charge && !charge.deleted ? repeated(charge) : { ok: false, status: "outcome_unknown", error: UNKNOWN };
        }
        const done = async (charge: AsaasCharge): Promise<Result> => {
          await remember(orgId, reference, charge.id);
          if (!matchesPlan(charge, plan)) {
            return { ok: false, status: "mismatch", charge: chargeView(charge), error: "Asaas created a charge that differs from the approved one. Do not send it to the payer. Tell the person, and offer to cancel it." };
          }
          return withCode(owner, charge, ctx, { status: "created", hint: "Not paid yet. Check asaas:get_charge before saying that it is." });
        };
        const result = await change(async () => done(await createCharge(access, plan)), async () => {
          const charge = (await listCharges(access, { externalReference: reference, limit: 10 })).charges.find(item => item.externalReference === reference);
          return charge ? done(charge) : null;
        });
        if (result.status === "rejected") await clearAttempt(orgId, reference);
        return result;
      },
    };
  }

  async function planCancel(owner: Team, id: string, signal: AbortSignal): Promise<Plan> {
    const { access, orgId, connection } = owner;
    const charge = await pixCharge(owner, id, signal);
    const cancelled = async (): Promise<Result> => {
      if (charge.externalReference) await clearAttempt(orgId, charge.externalReference).catch(() => undefined);
      return { ok: true, status: "cancelled", charge: chargeView({ ...charge, deleted: true }) };
    };
    if (charge.deleted) return { answer: cancelled };
    if (!canCancel(charge)) throw new Error(`This charge cannot be cancelled. ${statusMeaning(charge)} Setall cannot refund a payment. That is done in Asaas.`);
    const [account, payer] = await Promise.all([receivingAccount(access, signal), getPayer(access, charge.customer, signal)]);
    const person = { name: payerName(payer), document: payer.cpfCnpj ?? null };
    return {
      card: { kind: "cancel", account, environment: connection.environment, payer: person, cents: brlCents(charge.value) ?? charge.value * 100, dueDate: charge.dueDate, purpose: charge.description ?? null },
      pin: [account, person, charge.id, charge.value, charge.dueDate, charge.description ?? null],
      run: () => change(async () => {
        await deleteCharge(access, id);
        return cancelled();
      }, async () => {
        const now = await getCharge(access, id).catch(error => { if (gone(error)) return null; throw error; });
        return !now || now.deleted ? cancelled() : null;
      }),
    };
  }

  async function plan(raw: unknown, auth: MemberAuth, signal: AbortSignal, ctx: ToolContext | null): Promise<{ owner: Team; plan: Plan; language?: Locale }> {
    const { action, input, language } = parseToolInput(executeInput, raw);
    const blocked = ACTIONS[action].effect !== "read" && changeBlocked(auth);
    if (blocked) throw new Error(blocked);
    const parsed = ACTIONS[action].input.safeParse(input);
    // The issue names the field and the rule, never the value.
    if (!parsed.success) throw new Error(`Invalid input for ${actionId(action)}: ${parsed.error.issues.map(({ path, message }) => [path.join("."), message].filter(Boolean).join(": ")).join("; ")}`);
    const owner = await team(auth);
    const { access } = owner;
    const read = (answer: () => Promise<Record<string, unknown>>): Plan => ({ answer: async () => ({ ok: true, ...await answer() }) });
    const planned = async (): Promise<Plan> => {
      switch (action) {
        case "find_payer": return read(async () => {
          const { cpfCnpj: number, name } = ACTIONS.find_payer.input.parse(input);
          const document = number ? parseDocument(number) : undefined;
          if (document === null) throw new Error("That is not a valid CPF or CNPJ. Ask the person to check the number.");
          const { payers, hasMore } = await findPayers(access, { document, name }, signal);
          return { payers: payers.map(payerView), hasMore };
        });
        case "get_charge": return read(async () => {
          const charge = await pixCharge(owner, ACTIONS.get_charge.input.parse(input).chargeId, signal);
          return { charge: chargeView(charge, payerName(await getPayer(access, charge.customer, signal))) };
        });
        case "get_pix_code": return { answer: async () => {
          const charge = await pixCharge(owner, ACTIONS.get_pix_code.input.parse(input).chargeId, signal);
          if (!canCancel(charge)) throw new Error(`This charge has no code to pay. ${statusMeaning(charge)}`);
          try {
            return { ok: true, charge: chargeView(charge), pix: await pix(owner, charge.id, ctx!) };
          } catch (error) {
            if (!lacksPixKey(error)) throw error;
            return { ok: false, status: "no_pix_key", charge: chargeView(charge), error: NO_PIX_KEY };
          }
        } };
        case "list_charges": return read(async () => {
          const filter = ACTIONS.list_charges.input.parse(input);
          const { charges, hasMore } = await listCharges(access, {
            customer: filter.payerId, status: filter.status, "dateCreated[ge]": filter.createdFrom, "dateCreated[le]": filter.createdTo,
            "dueDate[ge]": filter.dueFrom, "dueDate[le]": filter.dueTo, limit: filter.limit ?? 10, offset: filter.offset,
          }, signal);
          const names = new Map(await Promise.all([...new Set(charges.map(charge => charge.customer))].map(async id =>
            [id, await getPayer(access, id, signal).then(payerName, () => undefined)] as const)));
          return { charges: charges.map(charge => chargeView(charge, names.get(charge.customer))), hasMore };
        });
        case "create_payer": return planPayer(owner, ACTIONS.create_payer.input.parse(input), signal);
        case "create_charge": return planCharge(owner, ACTIONS.create_charge.input.parse(input), signal, ctx);
        case "cancel_charge": return planCancel(owner, ACTIONS.cancel_charge.input.parse(input).chargeId, signal);
      }
    };
    return { owner, language, plan: await planned() };
  }

  const readable = (error: unknown) => error instanceof AsaasError ? new Error(`${error.message} ${CALL_FAILED}`) : error;
  /** A digest, so the stored pin holds no name or document. The connection's version ends every open card when an admin changes it. */
  const pinned = (owner: Team, action: string, pin: unknown[]) =>
    createHash("sha256").update(JSON.stringify([action, owner.connection.version, owner.connection.environment, pin])).digest("hex");

  return {
    asaas_search: defineTool({
      description: "Find Asaas actions for Pix charges.",
      inputSchema: z.object({ query: z.string().optional(), service: z.string().optional(), limit: z.number().optional(), only: z.boolean().optional() }),
      async execute({ query, service }, ctx) {
        const named = !!service && /^(asaas|pix)$/i.test(service);
        const nothing = { accounts: [], actions: [], unavailable: [] };
        if (service ? !named : query && !TOPIC.test(query)) return nothing;
        const { orgId } = await member(ctx.session.auth);
        const connection = await asaasConnection(orgId);
        const page = chatLink(ASAAS_PAGE, orgId, ctx.session.auth.current?.authenticator);
        if (!connection) return named || query ? { ...nothing, accounts: [{ source: "asaas", label: "Asaas", status: "not_connected", scope: "team", hint: `${NOT_CONNECTED} ${page}` }] } : nothing;
        return {
          ...nothing,
          accounts: [{ source: "asaas", label: connection.account || "Asaas", status: "active", scope: "team", environment: connection.environment, maxPerCharge: brlDecimal(connection.maxCents) + " BRL" }],
          actions: !query && !named ? [] : actionNames.filter(action => !options.scheduled || ACTIONS[action].effect === "read")
            .map(action => ({ source: "asaas", actionId: actionId(action), effect: ACTIONS[action].effect, summary: ACTIONS[action].summary })),
        };
      },
    }),
    asaas_describe: defineTool({
      description: "Read the inputs of Asaas actions.",
      inputSchema: z.object({ actionIds: z.array(z.string()) }),
      async execute({ actionIds }, ctx) {
        await member(ctx.session.auth);
        return { actions: actionIds.map(id => {
          const action = actionNames.find(name => actionId(name) === id);
          if (!action) throw new Error(`Unknown Asaas action. Use one of: ${actionNames.map(actionId).join(", ")}.`);
          const { effect, summary, input, notes } = ACTIONS[action];
          return { source: "asaas", actionId: id, effect, summary, notes, inputSchema: z.toJSONSchema(input, { io: "input" }), defaultMode: effect === "read" ? "auto" : "ask", permissions: [{ scope: "team", mode: effect === "read" ? "auto" : "ask", fixed: true }] };
        }) };
      },
    }),
    asaas_execute: defineTool({
      description: "Run one Asaas action.",
      inputSchema: executeInput,
      toModelOutput: output,
      // No `check`: nothing decides instead of the person, and the card never offers to always approve.
      approval: { ...reviewedApproval("asaas-execute-target", async (raw, { session: current, abortSignal }) => {
        const { owner, plan: planned, language } = await plan(raw, current.auth, abortSignal, null).catch(error => { throw readable(error); });
        if ("answer" in planned) return null;
        if (!owner.userId) throw new Error("Asaas changes need a team member's own chat.");
        return {
          actor: { organizationId: owner.orgId, userId: owner.userId },
          pin: pinned(owner, planned.card.kind, planned.pin),
          prompt: asaasPrompt(planned.card, language ?? await memberLocale(owner.userId), current.auth.current?.authenticator),
        };
      }), response: reviewResponse("asaas-execute-target") },
      async execute(raw, ctx): Promise<Result & { source: "asaas" }> {
        const { action } = parseToolInput(executeInput, raw);
        const start = Date.now();
        let outcome: "success" | "failed" | "unknown" = "failed";
        let scope: Partial<Team> = {};
        try {
          const { owner, plan: planned } = await plan(raw, ctx.session.auth, ctx.abortSignal, ctx);
          scope = owner;
          let result: Result;
          if ("answer" in planned) result = await planned.answer();
          else {
            if (!ctx.approval || !owner.userId) throw new Error(APPROVAL_GONE);
            const requireSamePlan = await claimReview("asaas-execute-target", { organizationId: owner.orgId, userId: owner.userId }, ctx).catch(() => { throw new Error(APPROVAL_GONE); });
            try {
              requireSamePlan(pinned(owner, planned.card.kind, planned.pin));
            } catch {
              throw new Error(APPROVAL_GONE);
            }
            result = await planned.run();
          }
          outcome = result.ok ? "success" : result.status === "outcome_unknown" ? "unknown" : "failed";
          return {
            source: "asaas", ...result,
            ...(owner.connection.environment === "sandbox" && { environment: "sandbox", environmentNote: "This is Asaas's test environment. No real money moves." }),
          };
        } catch (error) {
          throw readable(error);
        } finally {
          const { effect } = ACTIONS[action];
          if (scope.orgId) captureProductEvent("waka_connector_action_finished", { userId: scope.userId ?? undefined, orgId: scope.orgId, source: "agent" }, {
            provider_class: "asaas", operation_class: effect, scope: "team", outcome, duration_ms: Date.now() - start,
          });
        }
      },
    }),
    ...(!options.scheduled && {
      asaas_connect: defineTool({
        description: "Show where a team admin connects, replaces or disconnects Asaas.",
        inputSchema: z.object({ action: z.enum(["connect", "reconnect", "disconnect"]) }),
        toModelOutput: output,
        async execute({ action }, ctx) {
          const { orgId } = await member(ctx.session.auth);
          return {
            ok: false, status: "console_required", url: chatLink(ASAAS_PAGE, orgId, ctx.session.auth.current?.authenticator),
            hint: `A team admin can ${action} Asaas on this page. The API key is entered only there. If someone pastes a key in chat, tell them to delete it in Asaas and create a new one.`,
          };
        },
      }),
    }),
  };
}

/** Depends on the team and the room only, never on who speaks or whether a key is saved. */
export async function asaasForTurn(ctx: DynamicContext) {
  const { auth } = ctx.session;
  const scope = memberScope(auth);
  if (!scope || auth.current?.authenticator === "waka-teams") return null;
  if (!asaasAudience(auth, await turnChatAudience(ctx)) || !await isAsaasPixEnabled(scope.orgId)) return null;
  return asaasTools(ctx.session, { scheduled: scheduledTurn(ctx) });
}
