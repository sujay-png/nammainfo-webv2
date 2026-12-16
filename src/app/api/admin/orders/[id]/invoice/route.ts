import { NextResponse } from "next/server";
import { requireAdminAuth } from "@/admin/shared/lib/admin-auth";
import { createAdminClient } from "@/supabase/admin";
import { validateBillingDetails, type BillingDetails } from "@/lib/billing/gst";
import { createMissingInvoice } from "@/lib/invoices/service";

export const dynamic = "force-dynamic";

/** Creates the invoice of an older payment. Does not email it. */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdminAuth(request);
  if (!auth.authorized) return auth.response;

  const body = await request.json().catch(() => null);
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const billing: BillingDetails = {
    outsideKarnataka: body?.outsideKarnataka === true,
    state: text(body?.state),
    gstin: text(body?.gstin),
    email: text(body?.email),
  };
  const invalid = validateBillingDetails(billing);
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });

  try {
    const result = await createMissingInvoice(createAdminClient(), params.id, billing);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("[invoices] could not create the invoice:", err);
    return NextResponse.json({ error: "Could not create the invoice. Please try again." }, { status: 500 });
  }
}
