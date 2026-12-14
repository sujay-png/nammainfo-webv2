import { NextResponse } from "next/server";
import { sumEarningsByBeneficiary } from "@/lib/referrals/earnings";
import { requirePartnerAuth } from "@/admin/shared/lib/admin-auth";
import { createStaffNotification } from "@/lib/fulfillment/service";
import { fetchAllRows } from "@/lib/supabase/fetch-all-rows";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const auth = await requirePartnerAuth(request);
    if (!auth.authorized) {
      return auth.response;
    }

    const admin = auth.adminSupabase;
    const { data: withdrawals, error } = await fetchAllRows((from, to) =>
      admin
        .from("campaign_withdrawals")
        .select("id, amount, payout_method, account_details, status, notes, created_at, transferred_at")
        .eq("campaign_manager_id", auth.userId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to)
    );

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ withdrawals: withdrawals || [] });
  } catch (err: any) {
    console.error("[Campaign Withdrawals GET] Exception:", err);
    return NextResponse.json(
      { error: err.message || "Failed to load withdrawals" },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const auth = await requirePartnerAuth(req);
    if (!auth.authorized) {
      return auth.response;
    }

    const admin = auth.adminSupabase;
    const profile = auth.profile;
    const userId = auth.userId;

    const body = await req.json();
    const amount = Number(body.amount);
    const payoutMethod: "bank_transfer" | "upi" = body.payoutMethod;
    const accountDetails = body.accountDetails || {};

    if (!amount || isNaN(amount) || amount <= 0) {
      return NextResponse.json({ error: "Please enter a valid withdrawal amount" }, { status: 400 });
    }

    if (payoutMethod !== "bank_transfer" && payoutMethod !== "upi") {
      return NextResponse.json({ error: "Please choose Bank Transfer or UPI" }, { status: 400 });
    }

    if (payoutMethod === "bank_transfer") {
      if (!accountDetails.account_number || !accountDetails.ifsc) {
        return NextResponse.json(
          { error: "Account Number and IFSC Code are required for Bank Transfer" },
          { status: 400 }
        );
      }
    } else if (payoutMethod === "upi") {
      if (!accountDetails.upi_id) {
        return NextResponse.json(
          { error: "UPI ID or UPI Mobile Number is required" },
          { status: 400 }
        );
      }
    }

    // Fetch this partner's split earnings and existing withdrawals in parallel
    const [{ data: withdrawals, error: withdrawalsErr }, earningTotals] = await Promise.all([
      fetchAllRows((from, to) =>
        admin
          .from("campaign_withdrawals")
          .select("id, amount, status")
          .eq("campaign_manager_id", userId)
          .order("id", { ascending: true })
          .range(from, to)
      ),
      sumEarningsByBeneficiary(admin, [userId]),
    ]);

    // Never guess a balance: if either lookup fails, refuse instead of falling back to the
    // full referral amounts (which include the shares paid to people above this partner).
    if (withdrawalsErr || !earningTotals) {
      console.error("[Campaign Withdrawals POST] Balance lookup failed:", withdrawalsErr);
      return NextResponse.json(
        { error: "Could not confirm your balance right now. Please try again in a moment." },
        { status: 503 }
      );
    }

    // Earnings are split down the referral chain; this partner's balance is only their own share.
    const totalConverted = earningTotals.get(userId) || 0;

    let totalTransferredOrPending = 0;
    (withdrawals || []).forEach((w) => {
      if (w.status === "transferred" || w.status === "pending") {
        totalTransferredOrPending += Number(w.amount) || 0;
      }
    });

    const availableBalance = Math.max(0, totalConverted - totalTransferredOrPending);

    if (amount > availableBalance) {
      return NextResponse.json(
        {
          error: `Insufficient withdrawable balance. Available: ₹${availableBalance.toLocaleString(
            "en-IN"
          )}`,
        },
        { status: 400 }
      );
    }

    const { data: newWithdrawal, error: insertErr } = await admin
      .from("campaign_withdrawals")
      .insert({
        campaign_manager_id: userId,
        amount,
        payout_method: payoutMethod,
        account_details: accountDetails,
        status: "pending",
      })
      .select()
      .single();

    if (insertErr) {
      console.error("[Campaign Withdrawals POST] Error inserting:", insertErr);
      return NextResponse.json({ error: insertErr.message }, { status: 500 });
    }

    const partnerName =
      profile.business_name || profile.owner_name || profile.email || "Partner";
    await createStaffNotification(admin, {
      recipientRole: "admin",
      eventType: "partner_withdrawal_requested",
      severity: "action_required",
      title: `Withdrawal Request: ${partnerName}`,
      message: `${partnerName} requested a ₹${amount.toLocaleString("en-IN")} payout via ${
        payoutMethod === "bank_transfer" ? "Bank Transfer" : "UPI"
      }.`,
      entityType: "withdrawal",
      entityId: newWithdrawal.id,
      profileId: userId,
    });

    return NextResponse.json({
      success: true,
      withdrawal: newWithdrawal,
      message: "Withdrawal request submitted successfully. It will be reviewed by admin.",
    });
  } catch (err: any) {
    console.error("[Campaign Withdrawals POST] Exception:", err);
    return NextResponse.json(
      { error: err.message || "Failed to submit withdrawal request" },
      { status: 500 }
    );
  }
}
