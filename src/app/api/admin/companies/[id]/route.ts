import { NextResponse } from "next/server";
import { fetchBundledEmployeeIds } from "@/lib/fulfillment/service";
import { requireAdminAuth, requireStaffAuth } from "@/admin/shared/lib/admin-auth";
import type { CompanyWithEmployees, AccountStatus, SubscriptionPlanType } from "@/admin/entities/company/model/types";
import type { AdminEmployee } from "@/admin/entities/employee/model/types";
import { getMembership } from "@/lib/membership";
import { calculateProfileCompletion } from "@/lib/profile-completion";

export const dynamic = "force-dynamic";

const COMPANY_DETAIL_PROFILE_COLUMNS =
  "id, is_admin, role, subscription_plan, is_member, status, subscription_started_at, membership_expires_at, trial_approved_at, purchased_id_count, card_process, referred_by, referred_by_code, default_card_template_url, next_followup_at, next_followup_note, business_name, owner_name, email, phone, username, slug, created_at, avatar_url, logo_url, trial_status, trial_coupon_code, trial_requested_at, trial_extension_days, trial_follow_up_milestone, trial_follow_up_status, trial_follow_up_notes, cover_url, bio, address, services, products, social_links";
const COMPANY_DETAIL_EMPLOYEE_COLUMNS =
  "id, owner_id, name, designation, email, phone, slug, avatar_url, cover_url, is_active, plan, status, subscription_started_at, subscription_expires_at, created_at, card_process";

export async function GET(
  request: Request,
  { params }: { params: { id: string } }
) {
  const auth = await requireStaffAuth(request);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    const { id } = params;
    const supabase = auth.adminSupabase;

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

    // 1. Fetch profile (by UUID or slug/username)
    const buildProfileQuery = (cols: string) => {
      const q = supabase.from("profiles").select(cols);
      return isUuid ? q.eq("id", id) : q.or(`slug.eq.${id},username.eq.${id}`);
    };

    const profileRes = await buildProfileQuery(COMPANY_DETAIL_PROFILE_COLUMNS).maybeSingle();
    let p: any = profileRes.data;
    let profileErr = profileRes.error;
    if (profileErr && /column|schema cache/i.test(profileErr.message || "")) {
      const fallback = await buildProfileQuery("*").maybeSingle();
      p = fallback.data;
      profileErr = fallback.error;
    }

    if (profileErr || !p) {
      return NextResponse.json(
        { error: "Company not found" },
        { status: 404 }
      );
    }

    if (p.is_admin || p.role === "admin" || p.role === "designer" || p.subscription_plan === "none") {
      return NextResponse.json(
        { error: "Staff accounts are operators, not customer companies." },
        { status: 404 }
      );
    }

    // 2. Fetch employees, legacy card_process fallback note, and partner profile in parallel
    let cardProcess = (p.card_process && typeof p.card_process === "object") ? p.card_process : {};
    const needsCardProcessNote = Object.keys(cardProcess).length === 0;

    const [empRes, adminNotesRes, partnerRes, bundledIds] = await Promise.all([
      supabase
        .from("employees")
        .select(COMPANY_DETAIL_EMPLOYEE_COLUMNS)
        .eq("owner_id", p.id)
        .order("created_at", { ascending: true }),
      needsCardProcessNote
        ? supabase
            .from("profile_admin_notes")
            .select("follow_up_notes")
            .eq("profile_id", p.id)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      p.referred_by
        ? supabase
            .from("profiles")
            .select("business_name, owner_name, email")
            .eq("id", p.referred_by)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      // Team cards bought within 1 hour of the primary card follow its status.
      fetchBundledEmployeeIds(supabase, p.id),
    ]);

    let rawEmployees: any[] | null = empRes.data as any[] | null;
    if (empRes.error && /column|schema cache/i.test(empRes.error.message || "")) {
      const fallbackEmp = await supabase
        .from("employees")
        .select("*")
        .eq("owner_id", p.id)
        .order("created_at", { ascending: true });
      rawEmployees = fallbackEmp.data as any[] | null;
    } else if (empRes.error) {
      console.warn("[Admin API] Failed fetching employees:", empRes.error.message);
    }

    if (needsCardProcessNote && adminNotesRes.data?.follow_up_notes?.startsWith("__CARD_PROCESS_JSON__:")) {
      try {
        cardProcess = JSON.parse(adminNotesRes.data.follow_up_notes.replace("__CARD_PROCESS_JSON__:", ""));
      } catch {
        cardProcess = {};
      }
    }

    let referredByName: string | null = null;
    if (partnerRes.data) {
      referredByName =
        partnerRes.data.business_name || partnerRes.data.owner_name || partnerRes.data.email || "Partner";
    }

    // Free Trial & Pro Determination (consistent with companies list endpoint)
    const isTrial = p.subscription_plan === "trial";
    const hasCompanyProPlan = getMembership(p).isPaid;

    const plan: SubscriptionPlanType = isTrial
      ? "trial"
      : hasCompanyProPlan
      ? "pro"
      : "free";

    const employees: AdminEmployee[] = (rawEmployees || []).map((e: any) => {
      let empPlan: "free" | "pro" | "trial";
      if (e.plan) {
        empPlan = e.plan;
      } else if (e.status === "unassigned") {
        empPlan = "free";
      } else if (plan === "pro") {
        empPlan = "pro";
      } else if (plan === "trial") {
        empPlan = "trial";
      } else {
        empPlan = "free";
      }

      const isPremium = empPlan !== "free";
      const isActive = e.is_active ?? true;

      return {
        id: e.id,
        ownerId: e.owner_id,
        name: e.name,
        designation: e.designation,
        email: e.email,
        phone: e.phone,
        slug: e.slug,
        avatarUrl: e.avatar_url,
        coverUrl: e.cover_url,
        isActive,
        isPremium,
        plan: empPlan,
        subscriptionStartedAt: e.subscription_started_at || p.subscription_started_at || e.created_at,
        subscriptionExpiresAt: e.subscription_expires_at || p.membership_expires_at,
        status: e.status || (isActive ? (isPremium ? "active" : "unassigned") : "suspended"),
        createdAt: e.created_at,
        cardProcess: e.card_process && typeof e.card_process === "object" ? e.card_process : {},
        boughtWithPrimary: bundledIds.has(e.id),
      };
    });

    // Employee IDs quota & issued count (only active premium employees)
    const premiumEmployees = employees.filter((e) => e.isPremium && e.isActive);
    const premEmpCount = premiumEmployees.length;
    const purchasedCount = (p.purchased_id_count && p.purchased_id_count > premEmpCount) 
      ? Number(p.purchased_id_count) 
      : premEmpCount;

    // Determine latest employee expiry and earliest start date among active premium cards
    let latestEmployeeExpiry: string | null = null;
    let earliestEmployeeStart: string | null = null;
    for (const emp of premiumEmployees) {
      if (emp.subscriptionExpiresAt) {
        if (!latestEmployeeExpiry || new Date(emp.subscriptionExpiresAt).getTime() > new Date(latestEmployeeExpiry).getTime()) {
          latestEmployeeExpiry = emp.subscriptionExpiresAt;
        }
      }
      if (emp.subscriptionStartedAt) {
        if (!earliestEmployeeStart || new Date(emp.subscriptionStartedAt).getTime() < new Date(earliestEmployeeStart).getTime()) {
          earliestEmployeeStart = emp.subscriptionStartedAt;
        }
      }
    }

    // Primary card count: if company is on Pro or Trial, 1 primary card
    const primaryCardCount = plan === "pro" || plan === "trial" ? 1 : 0;

    // Team cards in use: active premium team members within Pro/Trial company
    const employeeCardsIssued = plan === "pro" || plan === "trial" ? premiumEmployees.length : 0;

    const totalCardsIssued = primaryCardCount + employeeCardsIssued;

    let startedAt: string | null = null;
    let expiresAt: string | null = null;

    if (plan === "trial") {
      startedAt = p.subscription_started_at || p.trial_approved_at || p.created_at;
      expiresAt = p.membership_expires_at;
    } else if (plan === "pro") {
      startedAt = p.subscription_started_at || earliestEmployeeStart || p.created_at;
      if (p.membership_expires_at) {
        expiresAt = p.membership_expires_at;
      } else if (latestEmployeeExpiry) {
        expiresAt = latestEmployeeExpiry;
      } else if (p.created_at) {
        expiresAt = new Date(new Date(p.created_at).getTime() + 365 * 24 * 60 * 60 * 1000).toISOString();
      }
    }

    // Same checklist the owner sees on Home (src/lib/profile-completion.ts).
    const completion = calculateProfileCompletion(p as unknown as Parameters<typeof calculateProfileCompletion>[0]);

    const company: CompanyWithEmployees = {
      profileCompletionPercentage: completion.percentage,
      profileCompletionMissing: completion.missingItems.map((m) => m.label),
      id: p.id,
      businessName: p.business_name || p.username || "Unnamed Business",
      ownerName: p.owner_name || "Owner",
      email: p.email,
      phone: p.phone,
      phoneNumber: p.phone,
      username: p.username,
      slug: p.slug || p.username || p.id,
      status: (p.status as AccountStatus) || "active",
      subscriptionPlan: plan,
      primaryCardCount,
      purchasedIdCount: purchasedCount,
      assignedIdCount: employees.length,
      totalCardsIssued,
      subscriptionStartedAt: startedAt,
      membershipExpiresAt: expiresAt,
      createdAt: p.created_at,
      avatarUrl: p.avatar_url,
      logoUrl: p.logo_url,
      referredBy: p.referred_by || null,
      referredByCode: p.referred_by_code || null,
      referredByName,
      defaultCardTemplateUrl: p.default_card_template_url || null,
      nextFollowupAt: p.next_followup_at || null,
      nextFollowupNote: p.next_followup_note || null,
      cardProcess,
      employees,

      // 100-Day Free Trial details
      trialStatus: p.trial_status || "none",
      trialCouponCode: p.trial_coupon_code || null,
      trialRequestedAt: p.trial_requested_at || null,
      trialApprovedAt: p.trial_approved_at || null,
      trialExtensionDays: p.trial_extension_days || 0,
      trialFollowUpMilestone: p.trial_follow_up_milestone || 0,
      trialFollowUpStatus: (p.trial_follow_up_status as "unattended" | "attended") || "unattended",
      trialFollowUpNotes: p.trial_follow_up_notes || "",
    };

    return NextResponse.json({ company });
  } catch (err: any) {
    console.error("[Admin API] Error in company detail:", err);
    return NextResponse.json(
      { error: err.message || "Failed to fetch company" },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: { id: string } }
) {
  const auth = await requireAdminAuth(request);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    const { id } = params;
    const supabase = auth.adminSupabase;

    // 1. Delete associated data
    await supabase.from("employees").delete().eq("owner_id", id);
    await supabase.from("cards").delete().eq("profile_id", id);
    await supabase.from("posts").delete().eq("profile_id", id);
    await supabase.from("reviews").delete().eq("profile_id", id);

    // 2. Delete profile
    const { error: profileDeleteError } = await supabase
      .from("profiles")
      .delete()
      .eq("id", id);

    if (profileDeleteError) {
      return NextResponse.json(
        { error: profileDeleteError.message },
        { status: 500 }
      );
    }

    // 3. If service role is available, remove from auth.users as well
    if (process.env.SUPABASE_SERVICE_ROLE_KEY && "auth" in supabase && (supabase as any).auth?.admin) {
      try {
        await (supabase as any).auth.admin.deleteUser(id);
      } catch (authErr) {
        console.warn("[Admin API] Could not delete from auth.users:", authErr);
      }
    }

    return NextResponse.json({ success: true, message: "Company deleted successfully" });
  } catch (err: any) {
    console.error("[Admin API] Error deleting company:", err);
    return NextResponse.json(
      { error: err.message || "Failed to delete company" },
      { status: 500 }
    );
  }
}
