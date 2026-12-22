import { NextResponse } from "next/server";
import { requireAdminAuth } from "@/admin/shared/lib/admin-auth";
import { createAdminClient } from "@/supabase/admin";
import { initialBillingDetails, orderTypeLabel, validateBillingDetails, type BillingDetails } from "@/lib/billing/gst";
import {
  INVOICE_SUMMARY_COLUMNS,
  canInvoiceOrder,
  createCombinedInvoice,
  toInvoiceSummary,
  type InvoiceSummary,
} from "@/lib/invoices/service";

export const dynamic = "force-dynamic";

export interface CompanyBill {
  key: string;
  label: string;
  /** Under the label: what a combined invoice covers. */
  details: string[];
  paidAt: string;
  amount: number;
  /** Null for orders paid before GST invoicing. */
  invoice: InvoiceSummary | null;
  /** Set when there is no invoice yet but one can be created. */
  createForOrderId: string | null;
}

/** Every bill of a company, newest first, including invoices whose order was deleted. */
export async function GET(request: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdminAuth(request);
  if (!auth.authorized) return auth.response;

  const admin = createAdminClient();
  const [ordersRes, invoicesRes, profileRes] = await Promise.all([
    admin
      .from("orders")
      .select("id, order_type, card_quantity, total_amount, status, razorpay_payment_id, created_at")
      .eq("profile_id", params.id),
    admin
      .from("invoices")
      .select(`${INVOICE_SUMMARY_COLUMNS}, issued_at, total_amount, data->orderIds`)
      .eq("profile_id", params.id),
    admin.from("profiles").select("gst_number, email").eq("id", params.id).maybeSingle(),
  ]);
  const error = ordersRes.error || invoicesRes.error || profileRes.error;
  if (error) {
    console.error("[invoices] could not load company bills:", error.message);
    return NextResponse.json({ error: "Could not load the invoices." }, { status: 500 });
  }

  const orders = new Map((ordersRes.data ?? []).map((o) => [o.id, o]));
  const labelOf = (orderId: string) => {
    const order = orders.get(orderId);
    return order ? orderTypeLabel(order.order_type, order.card_quantity) : "Deleted order";
  };
  const invoiced = new Set<string>();
  const bills: CompanyBill[] = (invoicesRes.data ?? []).map((row) => {
    const orderIds: string[] = Array.isArray(row.orderIds) ? row.orderIds : row.order_id ? [row.order_id] : [];
    for (const id of orderIds) invoiced.add(id);
    const combined = orderIds.length > 1;
    return {
      key: row.id,
      label: combined ? `Combined invoice (${orderIds.length} payments)` : orderIds[0] ? labelOf(orderIds[0]) : "Deleted order",
      details: combined ? orderIds.map(labelOf) : [],
      paidAt: row.issued_at,
      amount: Number(row.total_amount),
      invoice: toInvoiceSummary(row),
      createForOrderId: null,
    };
  });
  for (const order of orders.values()) {
    if (invoiced.has(order.id)) continue;
    bills.push({
      key: order.id,
      label: orderTypeLabel(order.order_type, order.card_quantity),
      details: [],
      paidAt: order.created_at,
      amount: Number(order.total_amount),
      invoice: null,
      createForOrderId: canInvoiceOrder(order) ? order.id : null,
    });
  }
  bills.sort((a, b) => b.paidAt.localeCompare(a.paidAt));
  return NextResponse.json({ bills, billing: initialBillingDetails(profileRes.data ?? {}) });
}

/** One invoice for several of the company's payments that have none. Does not email it. */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdminAuth(request);
  if (!auth.authorized) return auth.response;

  const body = await request.json().catch(() => null);
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const orderIds = Array.isArray(body?.orderIds) ? body.orderIds.filter((id: unknown) => typeof id === "string") : [];
  const billing: BillingDetails = {
    outsideKarnataka: body?.billing?.outsideKarnataka === true,
    state: text(body?.billing?.state),
    gstin: text(body?.billing?.gstin),
    email: text(body?.billing?.email),
  };
  const invalid = validateBillingDetails(billing);
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });

  try {
    const result = await createCombinedInvoice(createAdminClient(), params.id, orderIds, billing);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("[invoices] could not create the combined invoice:", err);
    return NextResponse.json({ error: "Could not create the invoice. Please try again." }, { status: 500 });
  }
}
