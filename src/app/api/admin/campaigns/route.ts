import { NextResponse } from "next/server";
import { sumEarningsByBeneficiary } from "@/lib/referrals/earnings";
import { requireAdminAuth } from "@/admin/shared/lib/admin-auth";
import { fetchAllRows } from "@/lib/supabase/fetch-all-rows";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await requireAdminAuth(request);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    const supabase = auth.adminSupabase;

    // Fetch managers, coupons, referrals (paged) and withdrawals (paged) in parallel
    const [
      { data: managers, error: mgrError },
      { data: coupons },
      { data: allReferrals },
      { data: allWithdrawals },
    ] = await Promise.all([
      supabase
        .from("profiles")
        .select("id, business_name, owner_name, email, phone, created_at, status, is_campaign_manager, role")
        .or("is_campaign_manager.eq.true,role.eq.campaign_manager")
        .order("created_at", { ascending: false }),
      supabase
        .from("campaign_coupons")
        .select("campaign_manager_id, code, discount_amount, reward_amount")
        .order("discount_amount", { ascending: true }),
      fetchAllRows((from, to) =>
        supabase
          .from("referrals")
          .select("id, campaign_manager_id, referred_user_id, status, amount_pending, amount_converted, amount_transferred, created_at")
          .order("created_at", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to)
      ),
      fetchAllRows((from, to) =>
        supabase
          .from("campaign_withdrawals")
          .select("id, campaign_manager_id, amount, payout_method, account_details, status, notes, created_at, transferred_at")
          .order("created_at", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to)
      ),
    ]);

    if (mgrError) {
      console.error("[Admin Campaigns] Error fetching managers:", mgrError);
      return NextResponse.json({ error: mgrError.message }, { status: 500 });
    }

    const managerList = managers || [];
    // Each partner's share of split referral earnings (null before the migration runs).
    const earningTotals = await sumEarningsByBeneficiary(supabase, managerList.map((m) => m.id));

    const couponMap = new Map<string, string[]>();
    (coupons || []).forEach((c: any) => {
      const list = couponMap.get(c.campaign_manager_id) || [];
      list.push(c.code);
      couponMap.set(c.campaign_manager_id, list);
    });

    const referralsByManager = new Map<string, any[]>();
    (allReferrals || []).forEach((r: any) => {
      const list = referralsByManager.get(r.campaign_manager_id) || [];
      list.push(r);
      referralsByManager.set(r.campaign_manager_id, list);
    });

    const withdrawalsByManager = new Map<string, any[]>();
    const pendingWithdrawalByManager = new Map<string, any>();
    (allWithdrawals || []).forEach((w: any) => {
      const list = withdrawalsByManager.get(w.campaign_manager_id) || [];
      list.push(w);
      withdrawalsByManager.set(w.campaign_manager_id, list);

      if (w.status === "pending" && !pendingWithdrawalByManager.has(w.campaign_manager_id)) {
        pendingWithdrawalByManager.set(w.campaign_manager_id, w);
      }
    });

    // 5. Aggregate KPIs and map managers
    let overallPending = 0;
    let overallConverted = 0;
    let overallTransferred = 0;

    const formattedManagers = managerList.map((m) => {
      const refs = referralsByManager.get(m.id) || [];
      const managerWithdrawals = withdrawalsByManager.get(m.id) || [];

      let pending = 0;
      let convertedTotal = 0;

      refs.forEach((r) => {
        pending += Number(r.amount_pending) || 0;
        convertedTotal += Number(r.amount_converted) || 0;
      });
      if (earningTotals) convertedTotal = earningTotals.get(m.id) || 0;

      let transferred = 0;
      managerWithdrawals.forEach((w) => {
        if (w.status === "transferred") {
          transferred += Number(w.amount) || 0;
        }
      });

      // Available converted balance awaiting transfer
      const converted = Math.max(0, convertedTotal - transferred);

      overallPending += pending;
      overallConverted += converted;
      overallTransferred += transferred;

      const pendingWithdrawal = pendingWithdrawalByManager.get(m.id) || null;

      return {
        id: m.id,
        name: m.owner_name || m.business_name || "Campaign Manager",
        businessName: m.business_name || "Business",
        email: m.email || "",
        phone: m.phone || "",
        couponCode: couponMap.get(m.id)?.join(", ") || null,
        referralCount: refs.length,
        amountPending: pending,
        amountConverted: converted,
        amountTransferred: transferred,
        createdAt: m.created_at,
        pendingWithdrawal,
      };
    });

    // Enrich all transactions with manager names for overall transaction history
    const managerNameMap = new Map<string, string>();
    managerList.forEach((m) => {
      managerNameMap.set(m.id, m.owner_name || m.business_name || "Manager");
    });

    const overallTransactions = (allWithdrawals || []).map((w) => ({
      ...w,
      managerName: managerNameMap.get(w.campaign_manager_id) || "Campaign Manager",
    }));

    return NextResponse.json({
      kpis: {
        campaignOwnersCount: managerList.length,
        totalReferrals: (allReferrals || []).length,
        totalAmountPending: overallPending,
        totalAmountConverted: overallConverted,
        totalAmountTransferred: overallTransferred,
      },
      managers: formattedManagers,
      overallTransactions,
    });
  } catch (err: any) {
    console.error("[Admin Campaigns GET] Exception:", err);
    return NextResponse.json(
      { error: err.message || "Failed to load admin campaigns" },
      { status: 500 }
    );
  }
}
