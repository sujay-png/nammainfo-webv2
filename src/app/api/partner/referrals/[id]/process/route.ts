import { NextResponse } from "next/server";
import { requirePartnerAuth } from "@/admin/shared/lib/admin-auth";
import { z } from "zod";
import { syncMilestoneChange } from "@/lib/fulfillment/service";
import { canRoleToggleMilestone, type CardProcessStepKey } from "@/lib/fulfillment/state-machine";

export const dynamic = "force-dynamic";

const cardProcessStepSchema = z.object({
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

export async function POST(
  req: Request,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await requirePartnerAuth(req, { allowAdmin: true });
    if (!auth.authorized) {
      return auth.response;
    }

    const admin = auth.adminSupabase;
    const { id: targetUserId } = params;
    const partnerProfile = auth.profile;
    const isAdmin = auth.isAdmin;

    // Verify ownership of the referral unless admin
    if (!isAdmin) {
      const { data: refRecord } = await admin
        .from("referrals")
        .select("id")
        .eq("campaign_manager_id", auth.userId)
        .eq("referred_user_id", targetUserId)
        .maybeSingle();

      if (!refRecord) {
        const { data: targetProfileCheck } = await admin
          .from("profiles")
          .select("referred_by")
          .eq("id", targetUserId)
          .maybeSingle();

        if (targetProfileCheck?.referred_by !== auth.userId) {
          return NextResponse.json(
            { error: "Forbidden: You are not the referring partner for this customer" },
            { status: 403 }
          );
        }
      }
    }

    const body = await req.json();
    const parsed = cardProcessStepSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid payload", details: parsed.error.issues },
        { status: 400 }
      );
    }

    const { stepKey, completed, date } = parsed.data;
    const actorRole = isAdmin ? "admin" : "partner";
    if (!canRoleToggleMilestone(actorRole, stepKey as CardProcessStepKey)) {
      return NextResponse.json(
        { error: "Physical print, dispatch, and delivery stages are handled by Designer & Admin." },
        { status: 403 }
      );
    }

    const actorName =
      partnerProfile?.owner_name || partnerProfile?.business_name || (isAdmin ? "Admin" : "Partner");

    const result = await syncMilestoneChange(admin, {
      profileId: targetUserId,
      stepKey: stepKey as CardProcessStepKey,
      completed,
      actor: { id: auth.userId, role: actorRole, name: actorName },
      date,
    });

    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    return NextResponse.json({
      success: true,
      cardProcess: result.cardProcess,
    });
  } catch (err: any) {
    console.error("[Partner Card Process API] Exception:", err);
    return NextResponse.json(
      { error: err.message || "Failed to update milestone" },
      { status: 500 }
    );
  }
}
