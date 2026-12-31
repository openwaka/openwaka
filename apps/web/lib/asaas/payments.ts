import { createHash } from "node:crypto";
import { z } from "zod";
import { asaasRequest, AsaasError, type AsaasAccess } from "./client";
import type { PayerDocument } from "./document";
import { brlCents, brlNumber } from "./money";

/** Field and status names are from the reference pages under https://docs.asaas.com/reference. */
export const PAYER_ID = /^cus_[A-Za-z0-9_]{1,60}$/;
export const CHARGE_ID = /^pay_[A-Za-z0-9_]{1,60}$/;

const payerSchema = z.object({
  id: z.string().regex(PAYER_ID), name: z.string().nullish(), cpfCnpj: z.string().nullish(), deleted: z.boolean().nullish(),
  email: z.string().nullish(), phone: z.string().nullish(), mobilePhone: z.string().nullish(), notificationDisabled: z.boolean().nullish(),
});
export type AsaasPayer = z.output<typeof payerSchema>;

const chargeSchema = z.object({
  id: z.string().regex(CHARGE_ID), customer: z.string().regex(PAYER_ID), value: z.number(), status: z.string(), billingType: z.string(),
  dueDate: z.string(), dateCreated: z.string().nullish(), paymentDate: z.string().nullish(), clientPaymentDate: z.string().nullish(),
  description: z.string().nullish(), externalReference: z.string().nullish(), deleted: z.boolean().nullish(), invoiceUrl: z.string().nullish(),
  subscription: z.string().nullish(), installment: z.string().nullish(),
});
export type AsaasCharge = z.output<typeof chargeSchema>;

const page = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item), hasMore: z.boolean().nullish() });
const accountSchema = z.object({
  status: z.string().nullish(), name: z.string().nullish(), companyName: z.string().nullish(), tradingName: z.string().nullish(), cpfCnpj: z.string().nullish(),
});
const qrSchema = z.object({ encodedImage: z.string().nullish(), payload: z.string().min(1), expirationDate: z.string().nullish() });

/** The Asaas account that receives the money. */
export async function receivingAccount(access: AsaasAccess, signal?: AbortSignal) {
  const { name, companyName, tradingName, cpfCnpj, status } = await asaasRequest(access, accountSchema, { path: "/myAccount/commercialInfo/", signal });
  return { name: (tradingName || companyName || name || "Asaas").trim(), document: cpfCnpj ?? null, status: status ?? null };
}

export async function findPayers(access: AsaasAccess, by: { document?: PayerDocument; name?: string; limit?: number }, signal?: AbortSignal) {
  const { data, hasMore } = await asaasRequest(access, page(payerSchema), {
    path: "/customers", query: { cpfCnpj: by.document?.value, name: by.name, limit: by.limit ?? 10 }, signal,
  });
  return { payers: data.filter(payer => !payer.deleted), hasMore: !!hasMore };
}

export const getPayer = (access: AsaasAccess, id: string, signal?: AbortSignal) =>
  asaasRequest(access, payerSchema, { path: `/customers/${id}`, signal });

/** Asaas can bill the merchant for messages it sends to payers, so Waka creates payers with them off. */
export const createPayer = (access: AsaasAccess, input: { name: string; document: PayerDocument }, signal?: AbortSignal) =>
  asaasRequest(access, payerSchema, {
    method: "POST", path: "/customers", body: { name: input.name, cpfCnpj: input.document.value, notificationDisabled: true }, signal,
  });

/** Asaas messages this payer about each charge: the switch is on and it has somewhere to write to. */
export const asaasNotifies = (payer: AsaasPayer) => !payer.notificationDisabled && !!(payer.email || payer.phone || payer.mobilePhone);

export type ChargeFilter = Partial<Record<"customer" | "status" | "externalReference" | "dateCreated[ge]" | "dateCreated[le]" | "dueDate[ge]" | "dueDate[le]", string>>
  & { limit?: number; offset?: number };

export async function listCharges(access: AsaasAccess, filter: ChargeFilter, signal?: AbortSignal) {
  const { data, hasMore } = await asaasRequest(access, page(chargeSchema), { path: "/payments", query: { billingType: "PIX", ...filter }, signal });
  return { charges: data.filter(charge => !charge.deleted), hasMore: !!hasMore };
}

export const getCharge = (access: AsaasAccess, id: string, signal?: AbortSignal) =>
  asaasRequest(access, chargeSchema, { path: `/payments/${id}`, signal });

export type ChargePlan = { payerId: string; cents: number; dueDate: string; description: string; externalReference: string };

export const createCharge = (access: AsaasAccess, plan: ChargePlan, signal?: AbortSignal) =>
  asaasRequest(access, chargeSchema, {
    method: "POST", path: "/payments", signal,
    body: {
      customer: plan.payerId, billingType: "PIX", value: brlNumber(plan.cents), dueDate: plan.dueDate,
      description: plan.description, externalReference: plan.externalReference,
    },
  });

/** Deleting a charge stops it from being paid. It never returns money. */
export async function deleteCharge(access: AsaasAccess, id: string, signal?: AbortSignal) {
  const { deleted } = await asaasRequest(access, z.object({ deleted: z.boolean() }), { method: "DELETE", path: `/payments/${id}`, signal });
  if (!deleted) throw new AsaasError("Asaas did not confirm that the charge was cancelled.", "unknown");
}

export const pixCode = (access: AsaasAccess, id: string, signal?: AbortSignal) =>
  asaasRequest(access, qrSchema, { path: `/payments/${id}/pixQrCode`, signal });

/**
 * The charge exists, but Asaas cannot make its code. It says so also while a registered key is ACTIVE in its list of keys,
 * and its docs allow some codes without a key, so a look at the keys before creating would not tell.
 */
export const lacksPixKey = (error: unknown) => error instanceof AsaasError && error.code === "invalid_action" && /chave pix/i.test(error.message);

/**
 * The same payer, amount, due date and order number are the same charge. The description is left out, because a retry
 * can word it differently. Two charges that agree on all of it need different order numbers.
 */
export function chargeReference(input: { organizationId: string; payerId: string; cents: number; dueDate: string; reference?: string }) {
  const parts = [input.organizationId, input.payerId, input.cents, input.dueDate, input.reference?.trim().toLowerCase() ?? ""];
  return `waka-${createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32)}`;
}

/** Only RECEIVED means the money is in the account. A CONFIRMED Pix can still be held for a risk check and returned. */
const STATUS_MEANING: Record<string, string> = {
  PENDING: "Not paid yet.",
  OVERDUE: "Not paid, and the due date has passed.",
  RECEIVED: "Paid. Asaas received the money.",
  CONFIRMED: "Asaas saw a payment but has not released it. It can still be returned to the payer, so do not call it paid.",
  RECEIVED_IN_CASH: "Someone marked it as paid outside Asaas. Asaas did not receive this money, so do not say that Asaas confirmed a payment.",
  AWAITING_RISK_ANALYSIS: "Asaas is checking the payment. Not paid yet.",
  REFUND_REQUESTED: "A refund was requested.",
  REFUND_IN_PROGRESS: "A refund is being processed.",
  REFUNDED: "The money was returned to the payer.",
};
export const isPaid = (charge: Pick<AsaasCharge, "status" | "deleted">) => charge.status === "RECEIVED" && !charge.deleted;
export const statusMeaning = (charge: Pick<AsaasCharge, "status" | "deleted">) =>
  charge.deleted ? "Cancelled. It can no longer be paid." : STATUS_MEANING[charge.status] ?? "Setall does not know this status. Do not call it paid.";
export const canCancel = (charge: AsaasCharge) =>
  !charge.deleted && charge.billingType === "PIX" && (charge.status === "PENDING" || charge.status === "OVERDUE");

/** What Asaas stored is what the member approved. */
export const matchesPlan = (charge: AsaasCharge, plan: ChargePlan) =>
  charge.customer === plan.payerId && brlCents(charge.value) === plan.cents && charge.dueDate === plan.dueDate && charge.billingType === "PIX";
