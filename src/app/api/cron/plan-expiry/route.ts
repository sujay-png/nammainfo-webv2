import { NextResponse } from "next/server";
import { createAdminClient } from "@/supabase/admin";
import { sendPlanExpiryAlerts } from "@/lib/push/plan-expiry";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/** Daily (vercel.json): push alerts for plans that end soon or have just ended. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    return NextResponse.json({ success: true, ...(await sendPlanExpiryAlerts(createAdminClient())) });
  } catch (err) {
    console.error("[push] plan expiry alerts failed:", err);
    return NextResponse.json({ error: "Plan expiry alerts failed" }, { status: 500 });
  }
}
