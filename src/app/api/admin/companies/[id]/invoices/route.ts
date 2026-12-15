import { NextResponse } from "next/server";
import { requireAdminAuth } from "@/admin/shared/lib/admin-auth";
import { createAdminClient } from "@/supabase/admin";
import { initialBillingDetails, orderTypeLabel } from "@/lib/billing/gst";
import {
  INVOICE_SUMMARY_COLUMNS,
  canInvoiceOrder,
  toInvoiceSummary,
  type InvoiceSummary,
} from "@/lib/invoices/service";

export const dynamic = "force-dynamic";

export interface CompanyBill {
  key: string;
  label: string;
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
      .select(`${INVOICE_SUMMARY_COLUMNS}, issued_at, total_amount`)
      .eq("profile_id", params.id),
    admin.from("profiles").select("gst_number, email").eq("id", params.id).maybeSingle(),
  ]);
  const error = ordersRes.error || invoicesRes.error || profileRes.error;
  if (error) {
    console.error("[invoices] could not load company bills:", error.message);
    return NextResponse.json({ error: "Could not load the invoices." }, { status: 500 });
  }

  const orders = new Map((ordersRes.data ?? []).map((o) => [o.id, o]));
  const invoiced = new Set<string>();
  const bills: CompanyBill[] = (invoicesRes.data ?? []).map((row) => {
    const order = row.order_id ? orders.get(row.order_id) : undefined;
    if (row.order_id) invoiced.add(row.order_id);
    return {
      key: row.id,
      label: order ? orderTypeLabel(order.order_type, order.card_quantity) : "Deleted order",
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
      paidAt: order.created_at,
      amount: Number(order.total_amount),
      invoice: null,
      createForOrderId: canInvoiceOrder(order) ? order.id : null,
    });
  }
  bills.sort((a, b) => b.paidAt.localeCompare(a.paidAt));
  return NextResponse.json({ bills, billing: initialBillingDetails(profileRes.data ?? {}) });
}
