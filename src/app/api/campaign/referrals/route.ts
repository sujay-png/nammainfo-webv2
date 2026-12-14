import { NextResponse } from "next/server";
import { directReferrerSharePercent, fetchEarningsFor } from "@/lib/referrals/earnings";
import { requirePartnerAuth } from "@/admin/shared/lib/admin-auth";
import { getDaysRemaining } from "@/admin/shared/lib/formatters";
import { fetchAllRows } from "@/lib/supabase/fetch-all-rows";
import { buildPartnerRefSuffix } from "@/lib/affiliate/requests";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const auth = await requirePartnerAuth(request);
    if (!auth.authorized) {
      return auth.response;
    }

    const admin = auth.adminSupabase;
    const managerProfile = auth.profile;
    const userId = auth.userId;

    // 1. Fetch referrals (paged, explicit columns), withdrawals (paged) and employee link in parallel
    const [
      { data: rawReferrals, error: refError },
      { data: withdrawals },
      { data: empRow },
      myEarnings,
      myDirectShare,
    ] =
      await Promise.all([
        fetchAllRows((from, to) =>
          admin
            .from("referrals")
            .select(
              "id, referred_user_id, coupon_code, source, status, amount_pending, amount_converted, amount_transferred, converted_at, renewal_count, created_at"
            )
            .eq("campaign_manager_id", userId)
            .order("created_at", { ascending: false })
            .order("id", { ascending: true })
            .range(from, to)
        ),
        fetchAllRows((from, to) =>
          admin
            .from("campaign_withdrawals")
            .select("amount, status")
            .eq("campaign_manager_id", userId)
            .order("created_at", { ascending: false })
            .order("id", { ascending: true })
            .range(from, to)
        ),
        admin
          .from("employees")
          .select("id, name, slug, owner_id, branch_id")
          .eq("user_id", userId)
          .maybeSingle(),
        // Split earnings (null before the migration runs) and this partner's share as direct referrer.
        fetchEarningsFor(admin, userId),
        directReferrerSharePercent(admin, userId),
      ]);

    if (refError) {
      console.error("[Campaign Referrals API] Error fetching referrals:", refError);
      return NextResponse.json({ error: refError.message }, { status: 500 });
    }

    // Without the split earnings we can't tell this partner's share, so show an error
    // rather than the full referral amounts (which include what people above them get).
    if (!myEarnings) {
      console.error("[Campaign Referrals API] Could not load referral earnings");
      return NextResponse.json(
        { error: "Could not load your earnings right now. Please try again in a moment." },
        { status: 503 }
      );
    }

    const referrals = rawReferrals || [];
    const refereeUserIds = referrals.map((r: any) => r.referred_user_id);

    // 2. Fetch referee profiles, referee employees, and partner owner/branch details in parallel
    let profileMap = new Map<string, any>();
    let employeesMap = new Map<string, any[]>();

    const [{ data: profiles }, { data: employees }, { data: ownerProf }, { data: empBranch }, { data: downstreamRefs }] =
      await Promise.all([
        refereeUserIds.length > 0
          ? admin
              .from("profiles")
              .select(
                "id, business_name, owner_name, email, phone, address, city, pincode, gst_number, website, avatar_url, subscription_plan, membership_expires_at, subscription_started_at, status, trial_status, trial_approved_at, card_process, created_at, slug, username"
              )
              .in("id", refereeUserIds)
          : Promise.resolve({ data: [] as any[] }),
        refereeUserIds.length > 0
          ? admin
              .from("employees")
              .select("id, owner_id, name, designation, phone, email, is_active, status, plan")
              .in("owner_id", refereeUserIds)
          : Promise.resolve({ data: [] as any[] }),
        empRow?.owner_id
          ? admin
              .from("profiles")
              .select("slug, username, business_name")
              .eq("id", empRow.owner_id)
              .maybeSingle()
          : Promise.resolve({ data: null as any }),
        empRow?.branch_id
          ? admin
              .from("branches")
              .select("slug")
              .eq("id", empRow.branch_id)
              .maybeSingle()
          : Promise.resolve({ data: null as any }),
        // How many people each of your referrals has referred (names are not shown, only the count).
        refereeUserIds.length > 0
          ? fetchAllRows((from, to) =>
              admin
                .from("referrals")
                .select("id, campaign_manager_id")
                .in("campaign_manager_id", refereeUserIds)
                .order("id", { ascending: true })
                .range(from, to)
            )
          : Promise.resolve({ data: [] as any[], error: null }),
      ]);

    const referCountByUser = new Map<string, number>();
    (downstreamRefs || []).forEach((r: any) => {
      referCountByUser.set(r.campaign_manager_id, (referCountByUser.get(r.campaign_manager_id) || 0) + 1);
    });

    // Your earnings per referral, and per person they came through (their own purchase + their network).
    const earnedByReferral = new Map<string, number>();
    const earnedThroughUser = new Map<string, number>();
    let totalEarned = 0;
    let networkEarned = 0;
    myEarnings.forEach((e) => {
      totalEarned += e.amount;
      if (e.level > 1) networkEarned += e.amount;
      earnedByReferral.set(e.referral_id, (earnedByReferral.get(e.referral_id) || 0) + e.amount);
      if (e.via_user_id) {
        earnedThroughUser.set(e.via_user_id, (earnedThroughUser.get(e.via_user_id) || 0) + e.amount);
      }
    });
    const shareFactor = myDirectShare / 100;

    if (profiles) {
      profiles.forEach((p: any) => profileMap.set(p.id, p));
    }
    if (employees) {
      employees.forEach((emp: any) => {
        const list = employeesMap.get(emp.owner_id) || [];
        list.push(emp);
        employeesMap.set(emp.owner_id, list);
      });
    }

    let totalTransferred = 0;
    let pendingWithdrawalTotal = 0;
    if (withdrawals) {
      withdrawals.forEach((w) => {
        if (w.status === "transferred") {
          totalTransferred += Number(w.amount) || 0;
        } else if (w.status === "pending") {
          pendingWithdrawalTotal += Number(w.amount) || 0;
        }
      });
    }

    // 4. Build enriched referrals list and compute KPIs
    let totalPendingAmount = 0;
    let totalConvertedAmount = 0;
    let upcomingRenewalsCount = 0;
    let nextUpcomingRenewal: {
      date: string | null;
      amountYouGet: number;
      userName: string;
      businessName: string;
      daysRemaining: number;
    } | null = null;

    const now = Date.now();
    const sixtyDaysMs = 60 * 24 * 60 * 60 * 1000;

    const enrichedReferrals = referrals.map((r) => {
      const p = profileMap.get(r.referred_user_id) || {};
      const team = employeesMap.get(r.referred_user_id) || [];

      // Determine real-time subscription status: free, trial, pro, expired
      const plan = p.subscription_plan || "free";
      const validity = getDaysRemaining(p.membership_expires_at, plan);
      const isExpired =
        plan !== "free" &&
        !validity.isLifetime &&
        (validity.isExpired ||
          p.status === "expired" ||
          (p.membership_expires_at ? new Date(p.membership_expires_at).getTime() <= now : false));

      let currentStatus: "free" | "trial" | "pro" | "expired" = "free";
      if (isExpired) {
        currentStatus = "expired";
      } else if (plan === "pro") {
        currentStatus = "pro";
      } else if (plan === "trial") {
        currentStatus = "trial";
      } else {
        currentStatus = "free";
      }

      // Your share only: the rest of each referral goes to the people above you.
      const pendingAmount = Math.round((Number(r.amount_pending) || 0) * shareFactor);
      const convertedAmount = earnedByReferral.get(r.id) || 0;
      totalPendingAmount += pendingAmount;
      totalConvertedAmount += convertedAmount;

      // Check upcoming renewal
      if (!isExpired && (currentStatus === "pro" || currentStatus === "trial") && p.membership_expires_at) {
        const expTime = new Date(p.membership_expires_at).getTime();
        const diff = expTime - now;
        if (diff > 0 && diff <= sixtyDaysMs) {
          upcomingRenewalsCount++;
          const amountYouGet = currentStatus === "pro" ? Math.round(500 * shareFactor) : 0;
          const daysRemaining = Math.ceil(diff / (24 * 60 * 60 * 1000));

          if (!nextUpcomingRenewal || expTime < new Date(nextUpcomingRenewal.date!).getTime()) {
            nextUpcomingRenewal = {
              date: p.membership_expires_at,
              amountYouGet,
              userName: p.owner_name || "User",
              businessName: p.business_name || "Business",
              daysRemaining,
            };
          }
        }
      }

      // Renewal fee for referee to renew: ₹1,999 base + ₹500 per extra card or team
      const teamCount = team.length;
      let renewalAmount = 0;
      if (currentStatus === "pro" || currentStatus === "trial") {
        renewalAmount = 1999 + Math.max(0, teamCount) * 500;
      }

      return {
        id: r.id,
        referredUserId: r.referred_user_id,
        couponCode: r.coupon_code,
        source: r.source,
        referralStatus: r.status, // "pending" | "converted" | "claimed"
        amountPending: pendingAmount,
        amountConverted: convertedAmount,
        amountTransferred: Number(r.amount_transferred) || 0,
        convertedAt: r.converted_at,
        renewalCount: r.renewal_count || 0,
        createdAt: r.created_at,

        // Profile details
        businessName: p.business_name || "Unnamed Business",
        ownerName: p.owner_name || "User",
        email: p.email || "",
        phone: p.phone || "",
        address: p.address || "",
        city: p.city || "",
        pincode: p.pincode || "",
        gstNumber: p.gst_number || "",
        website: p.website || "",
        avatarUrl: p.avatar_url || null,
        slug: p.slug || p.username || "",
        userPlan: currentStatus,
        membershipExpiresAt: p.membership_expires_at || null,
        subscriptionStartedAt: p.subscription_started_at || null,
        renewalAmount,
        cardProcess: p.card_process || {},
        // People this referral has referred, and everything you earned through them.
        referCount: referCountByUser.get(r.referred_user_id) || 0,
        earnedThrough: earnedThroughUser.get(r.referred_user_id) || 0,
        teamCount,
        teamMembers: team.map((t) => ({
          id: t.id,
          name: t.name,
          designation: t.designation,
          phone: t.phone,
          email: t.email,
          isActive: t.is_active,
        })),
      };
    });

    // Total earned includes your network (people your referrals referred).
    totalConvertedAmount = totalEarned;
    const withdrawableBalance = Math.max(0, totalConvertedAmount - totalTransferred);

    // Resolve public referral slug (preferring live profile username / card slug, and employee path for employee Partners)
    let managerPublicSlug: string = managerProfile.username || managerProfile.slug || "";
    if (!managerPublicSlug) {
      const { data: ownCard } = await admin
        .from("cards")
        .select("public_slug")
        .eq("profile_id", userId)
        .eq("is_active", true)
        .limit(1)
        .maybeSingle();
      if (ownCard?.public_slug) {
        managerPublicSlug = ownCard.public_slug;
      }
    }
    let employeeDisplayName: string | null = null;
    let isEmployeePartner = managerProfile.account_type === "employee";

    if (empRow) {
      isEmployeePartner = true;
      employeeDisplayName = empRow.name;
      const ownerSeg = ownerProf?.username || ownerProf?.slug;
      const branchSeg = empBranch?.slug || null;
      if (ownerSeg && empRow.slug) {
        managerPublicSlug = branchSeg
          ? `${ownerSeg}/${branchSeg}/${empRow.slug}`
          : `${ownerSeg}/${empRow.slug}`;
      }
    }

    return NextResponse.json({
      kpis: {
        totalUsers: enrichedReferrals.length,
        upcomingRenewalsCount,
        nextUpcomingRenewal,
        revenueThroughReferrals: totalConvertedAmount,
        networkEarnings: networkEarned,
        directSharePercent: myDirectShare,
        amountPending: totalPendingAmount,
        amountTransferred: totalTransferred,
        withdrawableBalance,
        pendingWithdrawalTotal,
      },
      referrals: enrichedReferrals,
      manager: {
        id: managerProfile.id,
        name: employeeDisplayName || managerProfile.owner_name || managerProfile.business_name || "Campaign Manager",
        businessName: managerProfile.business_name,
        email: managerProfile.email,
        phone: managerProfile.phone,
        slug: managerProfile.slug || null,
        username: managerProfile.username || null,
        publicSlug: managerPublicSlug || null,
        referralLinkPath: managerPublicSlug
          ? `${managerPublicSlug}-${buildPartnerRefSuffix(managerProfile.id)}`
          : null,
        isEmployeePartner,
      },
    });
  } catch (err: any) {
    console.error("[Campaign Referrals GET] Exception:", err);
    return NextResponse.json(
      { error: err.message || "Failed to load campaign referrals" },
      { status: 500 }
    );
  }
}
