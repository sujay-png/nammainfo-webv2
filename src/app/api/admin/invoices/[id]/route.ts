import { NextResponse } from "next/server";
import { requireAdminAuth } from "@/admin/shared/lib/admin-auth";
import { createAdminClient } from "@/supabase/admin";
import { isValidEmail } from "@/lib/billing/gst";
import { resendInvoice } from "@/lib/invoices/email";
import { renderInvoicePdf } from "@/lib/invoices/render-invoice";
import type { InvoiceRecord } from "@/lib/invoices/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The invoice PDF (?download=1 saves it instead of opening it). Admins only; customers get it by email. */
export async function GET(request: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdminAuth(request);
  if (!auth.authorized) return auth.response;

  try {
    const { data: invoice, error } = await createAdminClient()
      .from("invoices")
      .select("invoice_number, order_id, profile_id, issued_at, data")
      .eq("id", params.id)
      .maybeSingle<InvoiceRecord>();
    if (error) throw new Error(error.message);
    if (!invoice) return NextResponse.json({ error: "Invoice not found" }, { status: 404 });

    const pdf = await renderInvoicePdf(invoice);
    const disposition = new URL(request.url).searchParams.has("download") ? "attachment" : "inline";
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${disposition}; filename="${invoice.invoice_number}.pdf"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    console.error("[invoices] could not create the PDF:", err);
    return NextResponse.json({ error: "Could not open the invoice. Please try again." }, { status: 500 });
  }
}

/** Emails the invoice again, to the given address. */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdminAuth(request);
  if (!auth.authorized) return auth.response;

  const body = await request.json().catch(() => null);
  const email = typeof body?.email === "string" ? body.email.trim() : "";
  if (!isValidEmail(email)) {
    return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 });
  }
  const result = await resendInvoice(createAdminClient(), params.id, email);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 502 });
  if (result.skipped) {
    return NextResponse.json({ error: "This invoice is already being sent. Please refresh." }, { status: 409 });
  }
  return NextResponse.json({ success: true });
}
