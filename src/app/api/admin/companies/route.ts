import { NextResponse } from "next/server";
import { requireStaffAuth } from "@/admin/shared/lib/admin-auth";
import { loadAdminNotes } from "@/admin/shared/lib/admin-notes";
import type { Company, AdminStats, AccountStatus, SubscriptionPlanType } from "@/admin/entities/company/model/types";
import { calculateProfileCompletion } from "@/lib/profile-completion";
import { getMembership } from "@/lib/membership";

export const dynamic = "force-dynamic";

// Supabase caps every query at 1,000 rows by default, so large tables are
// read in pages of this size until a short page comes back.
const PAGE_SIZE = 1000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PageResult = { data: any[] | null; error: { message: string } | null };

async function fetchAllRows(buildPage: (from: number, to: number) => PromiseLike<PageResult>): Promise<PageResult> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows: any[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await buildPage(from, from + PAGE_SIZE - 1);
    if (error) return { data: rows.length ? rows : null, error };
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) break;
  }
  return { data: rows, error: null };
}

// Only the profile columns this route reads (the list, plan rules in
// lib/membership, and lib/profile-completion). If one is missing in some
// environment, the route falls back to "*".
const PROFILE_COLUMNS = [
  "id", "email", "is_admin", "role", "account_type", "status", "created_at",
  "business_name", "owner_name", "username", "slug", "phone", "address", "bio",
  "avatar_url", "logo_url", "cover_url", "services", "products", "social_links",
  "subscription_plan", "is_member", "membership_expires_at", "subscription_started_at", "purchased_id_count",
  "trial_status", "trial_coupon_code", "trial_requested_at", "trial_approved_at", "trial_extension_days",
  "trial_follow_up_milestone", "trial_follow_up_status", "trial_follow_up_notes",
  "follow_up_status", "follow_up_notes", "card_process",
  "is_campaign_manager", "referred_by", "referred_by_code",
  "default_card_template_url", "next_followup_at", "next_followup_note",
].join(", ");

export async function GET(request: Request) {
  const auth = await requireStaffAuth(request);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    const supabase = auth.adminSupabase;
    // Team member lists are only sent when asked for, or always to designers
    // (their workspace needs them, so one request serves them). The admin list
    // only needs counts, and the detail modal loads members itself.
    const includeEmployees =
      auth.role === "designer" || new URL(request.url).searchParams.get("include") === "employees";

    // Profiles, employees and cards are independent, so fetch them in parallel.
    const fetchProfiles = async (columns: string) =>
      fetchAllRows((from, to) =>
        supabase
          .from("profiles")
          .select(columns)
          .order("created_at", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to)
      );

    const [profilesResult, employeesResult, cardsResult] = await Promise.all([
      fetchProfiles(PROFILE_COLUMNS).then(async (res) => {
        if (!res.error) return res;
        console.warn("[Admin API] Column select failed, falling back to *:", res.error.message);
        return fetchProfiles("*");
      }),
      fetchAllRows((from, to) =>
        supabase
          .from("employees")
          .select("id, owner_id, name, designation, email, phone, slug, avatar_url, cover_url, is_active, is_premium, subscription_started_at, subscription_expires_at, status, created_at")
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to)
      ),
      fetchAllRows((from, to) =>
        supabase
          .from("cards")
          .select("id, profile_id, is_active, is_lost")
          .order("id", { ascending: true })
          .range(from, to)
      ),
    ]);

    const { data: profiles, error: profilesError } = profilesResult;
    if (profilesError) {
      console.error("[Admin API] Error fetching profiles:", profilesError);
      return NextResponse.json(
        { error: profilesError.message },
        { status: 500 }
      );
    }

    const { data: employees, error: employeesError } = employeesResult;
    if (employeesError) {
      console.warn("[Admin API] Warning fetching employees:", employeesError.message);
    }

    const employeeMap = new Map<string, number>();
    const rawEmployeeListMap = new Map<string, any[]>();
    const employeeExpiryMap = new Map<string, string>();
    const employeeStartMap = new Map<string, string>();
    if (employees) {
      for (const emp of employees) {
        const count = employeeMap.get(emp.owner_id) || 0;
        employeeMap.set(emp.owner_id, count + 1);

        const list = rawEmployeeListMap.get(emp.owner_id) || [];
        list.push(emp);
        rawEmployeeListMap.set(emp.owner_id, list);

        if (emp.subscription_expires_at) {
          const currentExp = employeeExpiryMap.get(emp.owner_id);
          if (!currentExp || new Date(emp.subscription_expires_at).getTime() > new Date(currentExp).getTime()) {
            employeeExpiryMap.set(emp.owner_id, emp.subscription_expires_at);
          }
        }
        if (emp.subscription_started_at) {
          const currentStart = employeeStartMap.get(emp.owner_id);
          if (!currentStart || new Date(emp.subscription_started_at).getTime() < new Date(currentStart).getTime()) {
            employeeStartMap.set(emp.owner_id, emp.subscription_started_at);
          }
        }
      }
    }

    // Cards: physical/digital cards issued and lost cards
    const { data: cards, error: cardsError } = cardsResult;
    if (cardsError) {
      console.warn("[Admin API] Warning fetching cards:", cardsError.message);
    }

    const cardMap = new Map<string, number>();
    let lostCardsCount = 0;
    if (cards) {
      for (const card of cards as any[]) {
        const count = cardMap.get(card.profile_id) || 0;
        cardMap.set(card.profile_id, count + 1);
        if (card.is_lost === true) {
          lostCardsCount++;
        }
      }
    }

    const now = Date.now();
    // 30 days renewal threshold as requested
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;

    let premiumCompaniesCount = 0;
    let totalCardsIssuedAll = 0;
    let totalPrimaryCardsAll = 0;
    let totalEmployeeCardsAll = 0;
    let totalAssignedIdsAll = 0;
    let totalCardsInUseAll = 0;
    let upcomingRenewalsCount = 0;
    let expiredCardsCount = 0;
    let suspendedCount = 0;
    let pendingTrialsCount = 0;
    let activeTrialsCount = 0;

    // Filter out internal staff accounts (Admins & Designers) so ONLY customer companies are listed
    const customerProfiles = (profiles || []).filter((p: any) => {
      const emailLower = (p.email || "").toLowerCase();
      const isStaff =
        p.is_admin === true ||
        p.role === "admin" ||
        p.role === "designer" ||
        p.subscription_plan === "none" ||
        p.account_type === "employee" ||
        emailLower === "abhishek.aksharadigital@gmail.com" ||
        emailLower === "aksharadigitalindia@outlook.com";

      return !isStaff;
    });

    // Build quick partner lookup map so Admin sees who manages Partner-referred accounts
    const profileById = new Map<string, any>((profiles || []).map((p: any) => [p.id, p]));

    // Admin-only follow-up notes live in their own table (lib/admin-notes).
    const notesMap = await loadAdminNotes(
      supabase,
      customerProfiles.map((p: any) => p.id as string)
    );

    const companies: Company[] = customerProfiles.map((p: any) => {
      const n = notesMap.get(p.id);
      const partnerRow = p.referred_by ? profileById.get(p.referred_by) : null;
      const referredByName = partnerRow
        ? partnerRow.business_name || partnerRow.owner_name || partnerRow.email || "Partner"
        : null;
      const assignedCount = employeeMap.get(p.id) || 0;
      const latestEmpExpiry = employeeExpiryMap.get(p.id);
      const hasValidEmpExpiry = Boolean(latestEmpExpiry && new Date(latestEmpExpiry).getTime() > now);

      // Free Trial & Pro Determination
      const isTrial = p.subscription_plan === "trial";
      if (p.trial_status === "pending_approval") {
        pendingTrialsCount++;
      }

      // Same rule as the public profile page (lib/membership), so the admin
      // console never shows "Pro" for a company whose public profile is
      // locked. A paid team member does NOT make the company Pro: set the
      // company's own plan for that.
      void hasValidEmpExpiry;
      const hasCompanyProPlan = getMembership(p).isPaid;

      const plan: SubscriptionPlanType = isTrial
        ? "trial"
        : hasCompanyProPlan
        ? "pro"
        : "free";

      // 1. Primary Card: Pro and Free Trial plans both grant 1 primary card
      const primaryCardCount = plan === "pro" || plan === "trial" ? 1 : 0;

      // Map raw employees with dynamic plan inheritance from company
      const rawEmployees = rawEmployeeListMap.get(p.id) || [];
      const mappedEmployees: any[] = rawEmployees.map((emp: any) => {
        let empPlan: "free" | "pro" | "trial";
        if (emp.plan) {
          empPlan = emp.plan;
        } else if (emp.status === "unassigned") {
          empPlan = "free";
        } else if (plan === "pro") {
          empPlan = "pro";
        } else if (plan === "trial") {
          empPlan = "trial";
        } else {
          empPlan = "free";
        }

        const isPremium = empPlan !== "free";
        const isActive = emp.is_active ?? true;

        return {
          id: emp.id,
          ownerId: emp.owner_id,
          name: emp.name,
          designation: emp.designation,
          email: emp.email,
          phone: emp.phone,
          slug: emp.slug,
          avatarUrl: emp.avatar_url,
          coverUrl: emp.cover_url,
          isActive,
          isPremium,
          plan: empPlan,
          subscriptionStartedAt: emp.subscription_started_at || p.subscription_started_at || emp.created_at,
          subscriptionExpiresAt: emp.subscription_expires_at || p.membership_expires_at,
          status: emp.status || (isActive ? (isPremium ? "active" : "unassigned") : "suspended"),
          createdAt: emp.created_at,
        };
      });

      // 2. Team Cards: All active premium/trial team members count as team cards
      const activeTeamMembers = (plan === "pro" || plan === "trial")
        ? mappedEmployees.filter((e) => e.isPremium && e.isActive)
        : [];
      const employeeCardsIssued = activeTeamMembers.length;

      // 3. Purchased ID Count
      const purchasedCount = (p.purchased_id_count && p.purchased_id_count > employeeCardsIssued) 
        ? Number(p.purchased_id_count) 
        : employeeCardsIssued;

      // Total cards issued for this company
      const totalCardsIssued = primaryCardCount + employeeCardsIssued;

      // Expiry dates: Free plan has NO subscription expiry
      let expiresAt: string | null = null;
      let startedAt: string | null = null;

      if (plan === "trial") {
        startedAt = p.subscription_started_at || p.trial_approved_at || p.created_at;
        expiresAt = p.membership_expires_at;
      } else if (plan === "pro") {
        startedAt = p.subscription_started_at || employeeStartMap.get(p.id) || p.created_at;
        if (p.membership_expires_at) {
          expiresAt = p.membership_expires_at;
        } else if (latestEmpExpiry) {
          expiresAt = latestEmpExpiry;
        } else if (p.created_at) {
          const joined = new Date(p.created_at).getTime();
          expiresAt = new Date(joined + 365 * 24 * 60 * 60 * 1000).toISOString();
        }
      }

      // Status mapping: determine active/expired dynamically based on valid subscription dates
      let status: AccountStatus = (p.status as AccountStatus) || "active";
      if (expiresAt && (plan === "pro" || plan === "trial")) {
        const expiryDate = new Date(expiresAt);
        const expiryTime = expiryDate.getTime();
        const diff = expiryTime - now;

        if (diff <= 0) {
          if (status !== "suspended") {
            status = "expired";
          }
          expiredCardsCount++;
        } else {
          if (status !== "suspended") {
            status = "active";
          }
          if (diff <= thirtyDaysMs) {
            upcomingRenewalsCount++;
          }
        }
      } else if (plan === "free") {
        if (status !== "suspended") {
          status = "active";
        }
      } else if (status === "expired") {
        expiredCardsCount++;
      }

      if (status === "suspended") {
        suspendedCount++;
      }

      const isPremium = plan !== "free";
      if (isPremium) {
        premiumCompaniesCount++;
        if (plan === "trial" && status === "active") {
          activeTrialsCount++;
        }
      }

      // Cards in use: count active cards for non-suspended, non-expired companies
      if (status !== "suspended" && status !== "expired") {
        totalCardsInUseAll += totalCardsIssued;
        totalPrimaryCardsAll += primaryCardCount;
        totalEmployeeCardsAll += employeeCardsIssued;
      }

      totalCardsIssuedAll += totalCardsIssued;
      totalAssignedIdsAll += assignedCount;

      const completion = calculateProfileCompletion(p);

      let cardProcess = (p.card_process && typeof p.card_process === "object") ? p.card_process : {};
      if (Object.keys(cardProcess).length === 0 && n?.followUpNotes?.startsWith("__CARD_PROCESS_JSON__:")) {
        try {
          cardProcess = JSON.parse(n.followUpNotes.replace("__CARD_PROCESS_JSON__:", ""));
        } catch {}
      }
      const followUpNotesClean = n?.followUpNotes?.startsWith("__CARD_PROCESS_JSON__:") ? "" : (n?.followUpNotes ?? (p.follow_up_notes || ""));

      return {
        id: p.id,
        businessName: p.business_name || p.username || "Unnamed Business",
        ownerName: p.owner_name || "Owner",
        email: p.email || null,
        phone: p.phone || null,
        phoneNumber: p.phone || null,
        username: p.username || null,
        slug: p.slug || p.username || p.id,
        status,
        subscriptionPlan: plan,
        primaryCardCount,
        purchasedIdCount: purchasedCount,
        assignedIdCount: assignedCount,
        totalCardsIssued,
        subscriptionStartedAt: startedAt,
        membershipExpiresAt: expiresAt,
        createdAt: p.created_at,
        avatarUrl: p.avatar_url,
        logoUrl: p.logo_url,
        followUpStatus: n?.followUpStatus ?? ((p.follow_up_status as "unattended" | "attended") || "unattended"),
        followUpNotes: followUpNotesClean,

        // 100-Day Free Trial details
        trialStatus: p.trial_status || "none",
        trialCouponCode: p.trial_coupon_code || null,
        trialRequestedAt: p.trial_requested_at || null,
        trialApprovedAt: p.trial_approved_at || null,
        trialExtensionDays: p.trial_extension_days || 0,
        trialFollowUpMilestone: n?.trialFollowUpMilestone ?? (p.trial_follow_up_milestone || 0),
        trialFollowUpStatus:
          n?.trialFollowUpStatus ?? ((p.trial_follow_up_status as "unattended" | "attended") || "unattended"),
        trialFollowUpNotes: n?.trialFollowUpNotes ?? (p.trial_follow_up_notes || ""),
        profileCompletionPercentage: completion.percentage,
        role: p.role || "user",
        isCampaignManager: Boolean(p.is_campaign_manager || p.role === "campaign_manager"),
        referredBy: p.referred_by || null,
        referredByCode: p.referred_by_code || null,
        referredByName,
        defaultCardTemplateUrl: p.default_card_template_url || null,
        nextFollowupAt: p.next_followup_at || null,
        nextFollowupNote: p.next_followup_note || null,
        cardProcess,
        ...(includeEmployees ? { employees: mappedEmployees } : {}),
      };
    });

    const stats: AdminStats = {
      totalCardsInUse: totalCardsInUseAll,
      upcomingRenewalsCount,
      expiredCardsCount,
      lostCardsCount,
      totalCompanies: companies.length,
      premiumCompaniesCount,
      totalCardsIssued: totalCardsIssuedAll,
      totalPrimaryCards: totalPrimaryCardsAll,
      totalEmployeeIds: totalEmployeeCardsAll,
      totalPurchasedIds: totalEmployeeCardsAll,
      totalAssignedIds: totalAssignedIdsAll,
      expiringSoonCount: upcomingRenewalsCount,
      suspendedCount,
      pendingTrialsCount,
      activeTrialsCount,
    };

    return NextResponse.json({
      companies,
      stats,
      // Lets the client reuse this response where team members are needed.
      includesEmployees: includeEmployees,
    });
  } catch (err: any) {
    console.error("[Admin API] Unexpected error:", err);
    return NextResponse.json(
      { error: err.message || "Internal server error" },
      { status: 500 }
    );
  }
}
