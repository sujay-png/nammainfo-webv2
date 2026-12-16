import { NextResponse } from "next/server";
import { createAdminClient } from "@/supabase/admin";
import { sendPendingInvoiceEmails } from "@/lib/invoices/email";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Daily (vercel.json): retries invoice emails that have not gone out.
 * Vercel sends CRON_SECRET as a bearer token when that variable is set.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    return NextResponse.json({ success: true, ...(await sendPendingInvoiceEmails(createAdminClient())) });
  } catch (err) {
    console.error("[invoices] email retry failed:", err);
    return NextResponse.json({ error: "Email retry failed" }, { status: 500 });
  }
}
