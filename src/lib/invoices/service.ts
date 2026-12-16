import type { SupabaseClient } from "@supabase/supabase-js";
import {
  STATE_CODES,
  PLAN_YEAR_MS,
  billingState,
  buildInclusiveQuote,
  normalizeGstin,
  planPeriodFor,
  type BillingDetails,
  type OrderType,
  type PlanPeriod,
  type Quote,
} from "@/lib/billing/gst";
import { INVOICE_COMPANY } from "./company";

export interface InvoiceBuyer {
  name: string;
  /** Contact person, when different from the business name. */
  contactName: string;
  phone: string;
  address: string;
  city: string;
  pincode: string;
  state: string;
  stateCode: string;
  gstin: string;
  /** Not printed; where the invoice is sent. */
  email: string;
}

/** Everything printed on an invoice. Saved with it, so later edits never change an issued invoice. */
export interface InvoiceData {
  seller: typeof INVOICE_COMPANY;
  buyer: InvoiceBuyer;
  quote: Quote;
  paymentId: string;
  orderId: string;
  orderedAt: string;
  orderType: OrderType;
  /** Plan dates, on the PDF and in the email. */
  planPeriod: PlanPeriod | null;
  /** False: never emailed automatically, only when an admin sends it. */
  autoEmail?: boolean;
}

export interface InvoiceRecord {
  invoice_number: string;
  order_id: string | null;
  profile_id: string | null;
  issued_at: string;
  data: InvoiceData;
}

// Filled in by older checkouts when the profile had no name or address.
const PLACEHOLDERS = ["Company Owner", "Company Headquarters"];
const text = (value: unknown) => {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return PLACEHOLDERS.includes(trimmed) ? "" : trimmed;
};

/** Bill-to details: the business on the profile, at the address given at checkout. */
export function buildInvoiceBuyer(input: {
  profile: {
    business_name?: string | null;
    owner_name?: string | null;
    phone?: string | null;
    address?: string | null;
    city?: string | null;
    pincode?: string | null;
  };
  shipping: Record<string, unknown>;
  state: string;
  gstin: string;
  email: string;
}): InvoiceBuyer {
  const { profile, shipping } = input;
  const contactName = text(shipping.fullName) || text(profile.owner_name);
  const name = text(profile.business_name) || contactName || "Customer";
  const street = text(shipping.street);
  return {
    name,
    contactName: contactName === name ? "" : contactName,
    phone: text(shipping.phone) || text(profile.phone),
    address: street || text(profile.address),
    // City and PIN belong to the street they were entered with.
    city: text(shipping.city) || (street ? "" : text(profile.city)),
    pincode: text(shipping.pincode) || (street ? "" : text(profile.pincode)),
    state: input.state,
    stateCode: STATE_CODES[input.state] ?? "",
    gstin: normalizeGstin(input.gstin),
    email: input.email,
  };
}

/**
 * Issues the tax invoice for a paid order. Safe to call again: an order only
 * ever gets one invoice. Never throws, so a billing problem can't undo a
 * payment that has already been applied; a repeat call (Razorpay sends both
 * checkout and webhook) fills in an invoice that failed the first time.
 */
export async function ensureInvoice(admin: SupabaseClient, orderId: string): Promise<void> {
  try {
    const { data: order, error: orderErr } = await admin
      .from("orders")
      .select("id, profile_id, order_type, razorpay_order_id, razorpay_payment_id, created_at")
      .eq("id", orderId)
      .single();
    if (orderErr || !order) throw new Error(orderErr?.message || "order not found");

    const { data: checkout, error: checkoutErr } = await admin
      .from("payment_checkouts")
      .select("quote, buyer")
      .eq("razorpay_order_id", order.razorpay_order_id)
      .maybeSingle();
    if (checkoutErr) throw new Error(checkoutErr.message);
    // Checkout opened before GST billing went live: no tax was charged.
    if (!checkout) return;

    const data: InvoiceData = {
      seller: INVOICE_COMPANY,
      buyer: checkout.buyer,
      quote: checkout.quote,
      paymentId: order.razorpay_payment_id ?? "",
      orderId: order.id,
      orderedAt: order.created_at,
      orderType: order.order_type,
      planPeriod: planPeriodFor(order.order_type, order.created_at, checkout.quote),
    };
    const { error } = await admin.rpc("issue_invoice", {
      p_order_id: order.id,
      p_profile_id: order.profile_id,
      p_data: data,
    });
    if (error) throw new Error(error.message);
  } catch (err) {
    console.error(`[invoices] could not issue the invoice for order ${orderId}:`, err);
  }
}

/**
 * Creates the invoice of a payment that has none, on an admin's request.
 * Payments from before GST billing are treated as GST-inclusive. Payments made
 * since then use what was quoted at checkout, and ignore `billing`.
 */
export async function createMissingInvoice(
  admin: SupabaseClient,
  orderId: string,
  billing: BillingDetails
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const { data: order, error } = await admin
    .from("orders")
    .select(
      "id, profile_id, order_type, card_quantity, total_amount, status, shipping_address, razorpay_order_id, razorpay_payment_id, created_at"
    )
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!order) return { ok: false, status: 404, error: "Order not found." };
  if (!canInvoiceOrder(order)) {
    return { ok: false, status: 400, error: "Only paid orders that were not cancelled can have an invoice." };
  }

  const { data: checkout, error: checkoutErr } = await admin
    .from("payment_checkouts")
    .select("quote, buyer")
    .eq("razorpay_order_id", order.razorpay_order_id)
    .maybeSingle();
  if (checkoutErr) throw new Error(checkoutErr.message);

  let buyer = checkout?.buyer;
  let quote = checkout?.quote;
  if (!checkout) {
    const { data: profile, error: profileErr } = await admin
      .from("profiles")
      .select(
        "business_name, owner_name, phone, address, city, pincode, subscription_started_at, membership_expires_at"
      )
      .eq("id", order.profile_id)
      .single();
    if (profileErr) throw new Error(profileErr.message);
    buyer = buildInvoiceBuyer({
      profile,
      shipping: order.shipping_address ?? {},
      state: billingState(billing),
      gstin: billing.gstin,
      email: billing.email.trim(),
    });
    quote = buildInclusiveQuote({
      orderType: order.order_type,
      cardQuantity: Number(order.card_quantity),
      amountPaid: Number(order.total_amount),
      outsideKarnataka: billing.outsideKarnataka,
    });
    // Today's plan dates only apply if the plan has not been renewed since this payment.
    const expiresAt = profile.membership_expires_at;
    const sameYear =
      expiresAt && new Date(expiresAt).getTime() - new Date(order.created_at).getTime() <= PLAN_YEAR_MS;
    if (order.order_type !== "renewal" && sameYear) {
      quote.planStartedAt = profile.subscription_started_at;
      quote.planExpiresAt = expiresAt;
    }
  }

  const data: InvoiceData = {
    seller: INVOICE_COMPANY,
    buyer,
    quote,
    paymentId: order.razorpay_payment_id,
    orderId: order.id,
    orderedAt: order.created_at,
    orderType: order.order_type,
    planPeriod: planPeriodFor(order.order_type, order.created_at, quote),
    autoEmail: false,
  };
  const { error: issueErr } = await admin.rpc("issue_invoice", {
    p_order_id: order.id,
    p_profile_id: order.profile_id,
    p_data: data,
  });
  if (issueErr) throw new Error(issueErr.message);
  return { ok: true };
}

export function canInvoiceOrder(order: {
  status: string;
  total_amount: number | string;
  razorpay_payment_id: string | null;
}): boolean {
  return Boolean(order.razorpay_payment_id) && Number(order.total_amount) > 0 && order.status !== "cancelled";
}

export interface InvoiceSummary {
  id: string;
  number: string;
  emailTo: string | null;
  emailedAt: string | null;
  emailError: string | null;
}

export const INVOICE_SUMMARY_COLUMNS = "id, order_id, invoice_number, email_to, emailed_at, email_error";

export function toInvoiceSummary(row: {
  id: string;
  invoice_number: string;
  email_to: string | null;
  emailed_at: string | null;
  email_error: string | null;
}): InvoiceSummary {
  return {
    id: row.id,
    number: row.invoice_number,
    emailTo: row.email_to,
    emailedAt: row.emailed_at,
    emailError: row.email_error,
  };
}

/** Invoice number and email status by order id, for order lists. Empty if the invoices table is not there yet. */
export async function getInvoiceSummaries(
  supabase: SupabaseClient,
  orderIds: string[]
): Promise<Map<string, InvoiceSummary>> {
  const summaries = new Map<string, InvoiceSummary>();
  // In chunks, to keep the request URL short.
  for (let i = 0; i < orderIds.length; i += 200) {
    const { data, error } = await supabase
      .from("invoices")
      .select(INVOICE_SUMMARY_COLUMNS)
      .in("order_id", orderIds.slice(i, i + 200));
    if (error) {
      console.error("[invoices] could not load invoices:", error.message);
      break;
    }
    for (const row of data ?? []) {
      if (row.order_id) summaries.set(row.order_id, toInvoiceSummary(row));
    }
  }
  return summaries;
}
