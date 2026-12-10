import { NextResponse } from "next/server";
import { z } from "zod";
import { requireStaffAuth } from "@/admin/shared/lib/admin-auth";
import { getMembership } from "@/lib/membership";
import { syncEmployeeMilestoneChange } from "@/lib/fulfillment/service";
import type { CardProcessStepKey } from "@/lib/fulfillment/state-machine";

export const dynamic = "force-dynamic";

const schema = z.object({
  stepKey: z.enum([
    "greetings_sent",
    "customer_responded_designing",
    "card_printed_approved",
    "card_posted",
    "card_delivered",
    "followup_1_done",
    "followup_2_done",
    "followup_3_done",
    "pro_active",
  ]),
  completed: z.boolean(),
  date: z.string().optional(),
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Mark a card status step for one team member of a company. */
export async function POST(
  request: Request,
  { params }: { params: { id: string; employeeId: string } }
) {
  const auth = await requireStaffAuth(request);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    if (!UUID_RE.test(params.id) || !UUID_RE.test(params.employeeId)) {
      return NextResponse.json({ error: "Invalid company or team member id" }, { status: 400 });
    }

    const parsed = schema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid parameters", details: parsed.error.issues },
        { status: 400 }
      );
    }

    const supabase = auth.adminSupabase;
    const { data: profile } = await supabase
      .from("profiles")
      .select("id, subscription_plan, is_member, membership_expires_at, status")
      .eq("id", params.id)
      .maybeSingle();

    if (!profile) {
      return NextResponse.json({ error: "Company not found" }, { status: 404 });
    }

    // Same lock as the company's own status: only Free Trial and Pro accounts have cards in production.
    const isTrial = profile.subscription_plan === "trial";
    if (!isTrial && !getMembership(profile).isPaid) {
      return NextResponse.json(
        { error: "Card status is locked for Free Plan accounts. Upgrade to Pro or Free Trial first." },
        { status: 403 }
      );
    }

    const { stepKey, completed, date } = parsed.data;
    const result = await syncEmployeeMilestoneChange(supabase, {
      profileId: profile.id,
      employeeId: params.employeeId,
      stepKey: stepKey as CardProcessStepKey,
      completed,
      actor: { id: auth.userId, role: auth.role },
      date,
    });

    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    return NextResponse.json({ success: true, cardProcess: result.cardProcess });
  } catch (err: any) {
    console.error("[Employee Card Process API] Unexpected error:", err);
    return NextResponse.json(
      { error: err.message || "Failed to update team member status" },
      { status: 500 }
    );
  }
}
