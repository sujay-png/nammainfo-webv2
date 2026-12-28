"use client";

import { disablePush } from "@/features/push/browser";
import React, { useState, useEffect, useMemo, useCallback, useDeferredValue } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { Loader2, Shield } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { AdminHeader } from "@/admin/widgets/admin-header/ui/AdminHeader";
import { AdminSidebar } from "@/admin/widgets/admin-sidebar/ui/AdminSidebar";
import {
  KpiMetricsGrid,
  type AdminViewFilter,
} from "@/admin/widgets/kpi-metrics/ui/KpiMetricsGrid";
import { CompaniesTable } from "@/admin/widgets/companies-table/ui/CompaniesTable";
import { CompanyFiltersBar } from "@/admin/features/company-filters/ui/CompanyFiltersBar";
import { DeleteCompanyModal } from "@/admin/features/delete-company/ui/DeleteCompanyModal";
import { AdminApiError, fetchAdminCompanies } from "@/admin/entities/company/api/company-api";
import { fetchAdminOrderCounts } from "@/admin/entities/order/api/order-api";
import { fetchAffiliateCounts } from "@/admin/entities/affiliate/api/affiliate-api";
import {
  fetchActionItems,
  markActionItemRead,
  subscribeActionItems,
  type ActionItem,
} from "@/admin/entities/action-item/api/action-items-api";
import type {
  NotificationSource,
  StaffNotificationItem,
} from "@/admin/widgets/notifications/ui/StaffNotificationsBell";
import { getDaysRemaining } from "@/admin/shared/lib/formatters";
import { prefetchAdminTab, preloadAllAdminTabsWhenIdle } from "@/admin/shared/lib/admin-tab-prefetch";
import { useTabReactivate } from "@/admin/shared/lib/use-tab-reactivate";
import type {
  Company,
  AdminStats,
  CompanyFilters,
} from "@/admin/entities/company/model/types";

// Everything not on the default overview screen is split into its own chunk
// and only downloaded when that tab / view / modal is first shown.
const TabLoading = () => (
  <div className="flex flex-1 items-center justify-center p-10">
    <Loader2 size={20} className="animate-spin text-[var(--muted-foreground)]" />
  </div>
);
const ActionRequiredView = dynamic(() => import("@/admin/views/ActionRequiredView").then((m) => m.ActionRequiredView), { loading: TabLoading });
const AdminOrdersView = dynamic(() => import("@/admin/views/AdminOrdersView").then((m) => m.AdminOrdersView), { loading: TabLoading });
const DesignerDashboardView = dynamic(() => import("@/admin/views/DesignerDashboardView").then((m) => m.DesignerDashboardView), { loading: TabLoading });
const StaffAccountsView = dynamic(() => import("@/admin/widgets/staff-accounts/ui/StaffAccountsView").then((m) => m.StaffAccountsView), { loading: TabLoading });
const AdminCampaignsView = dynamic(() => import("@/admin/views/AdminCampaignsView").then((m) => m.AdminCampaignsView), { loading: TabLoading });
const AffiliateRequestsView = dynamic(() => import("@/admin/views/AffiliateRequestsView").then((m) => m.AffiliateRequestsView), { loading: TabLoading });
const UpcomingRenewalsTable = dynamic(() => import("@/admin/widgets/upcoming-renewals/ui/UpcomingRenewalsTable").then((m) => m.UpcomingRenewalsTable), { loading: TabLoading });
const ExpiredCardsTable = dynamic(() => import("@/admin/widgets/expired-cards/ui/ExpiredCardsTable").then((m) => m.ExpiredCardsTable), { loading: TabLoading });
const FreeTrialsTable = dynamic(() => import("@/admin/widgets/free-trials/ui/FreeTrialsTable").then((m) => m.FreeTrialsTable), { loading: TabLoading });
const CompanyDetailModal = dynamic(() => import("@/admin/widgets/company-detail-modal/ui/CompanyDetailModal").then((m) => m.CompanyDetailModal), { ssr: false });

const VIEWED_STORAGE_KEY = "nammainfo_admin_viewed_companies";

type DetailTab = "status" | "overview" | "subscription" | "employees" | "qrcodes";

/** Which company-details tab handles a given notification / action item. */
function detailTabFor(eventType: string): DetailTab {
  if (eventType.startsWith("payment_") || eventType === "trial_applied") return "status";
  if (eventType === "employee_card_submitted" || eventType === "branch_card_submitted") return "employees";
  if (eventType.startsWith("expiry_")) return "subscription";
  return "overview";
}
// Highlight new accounts created in the last 5 days until viewed
const RECENT_CUTOFF_MS = 5 * 24 * 60 * 60 * 1000;

export const AdminDashboardView: React.FC = () => {
  const router = useRouter();
  const [authLoading, setAuthLoading] = useState(true);
  const [currentTab, setCurrentTab] = useState<string>("overview");
  // Tabs stay mounted (hidden) after their first visit, so switching back is instant
  // and keeps scroll, filters and open panels instead of remounting and refetching.
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<string>>(() => new Set(["overview"]));
  const goToTab = useCallback((tab: string) => {
    setVisitedTabs((prev) => (prev.has(tab) ? prev : new Set(prev).add(tab)));
    setCurrentTab(tab);
  }, []);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [stats, setStats] = useState<AdminStats>({
    totalCompanies: 0,
    premiumCompaniesCount: 0,
    totalCardsIssued: 0,
    totalPrimaryCards: 0,
    totalEmployeeIds: 0,
    totalPurchasedIds: 0,
    totalAssignedIds: 0,
    expiringSoonCount: 0,
    suspendedCount: 0,
    totalCardsInUse: 0,
    upcomingRenewalsCount: 0,
    expiredCardsCount: 0,
    lostCardsCount: 0,
    pendingTrialsCount: 0,
    activeTrialsCount: 0,
  });
  const [loading, setLoading] = useState(true);

  // Active top KPI filter view: "all" | "active_trials" | "upcoming_renewals" | "expired"
  const [activeView, setActiveView] = useState<AdminViewFilter>("all");

  // Filters state for all companies
  const [filters, setFilters] = useState<CompanyFilters>({
    search: "",
    tab: "all",
    sortBy: "recent",
  });
  const deferredSearch = useDeferredValue(filters.search);

  // Modal states
  const [selectedCompany, setSelectedCompany] = useState<Company | null>(null);
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [detailInitialTab, setDetailInitialTab] = useState<DetailTab | undefined>(undefined);
  // Team member whose card status opens first (from a "card details submitted" item),
  // and the label of the button that takes the admin back where they came from.
  const [detailInitialEmployeeId, setDetailInitialEmployeeId] = useState<string | undefined>(undefined);
  const [detailBackLabel, setDetailBackLabel] = useState<string | undefined>(undefined);
  // Company details opened from the notifications list: reopen that list when they close.
  const [returnToNotifications, setReturnToNotifications] = useState<NotificationSource | null>(null);
  const [reopenNotifications, setReopenNotifications] = useState<{ source: NotificationSource; nonce: number } | null>(null);
  const [actionRequiredCount, setActionRequiredCount] = useState<number>(0);
  const [deleteTarget, setDeleteTarget] = useState<Company | null>(null);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [pendingOrdersCount, setPendingOrdersCount] = useState<number>(0);
  const [pendingAffiliateCount, setPendingAffiliateCount] = useState<number>(0);
  const [userRole, setUserRole] = useState<"admin" | "designer">("admin");

  const [unauthorizedEmail, setUnauthorizedEmail] = useState<string | null>(null);

  // Track company IDs that have been viewed by admin (email-style read tracking)
  const [viewedCompanyIds, setViewedCompanyIds] = useState<Set<string>>(() => {
    if (typeof window === "undefined") return new Set();
    try {
      const raw = localStorage.getItem(VIEWED_STORAGE_KEY);
      if (raw) return new Set(JSON.parse(raw));
    } catch (e) {
      console.warn("Failed to read viewed companies from localStorage:", e);
    }
    return new Set();
  });

  // Seed older accounts on first run so they don't all look unread
  useEffect(() => {
    if (typeof window === "undefined" || companies.length === 0) return;
    try {
      const raw = localStorage.getItem(VIEWED_STORAGE_KEY);
      if (!raw) {
        const now = Date.now();
        // Mark accounts older than 5 days as already viewed
        const olderIds = companies
          .filter((c) => now - new Date(c.createdAt).getTime() > RECENT_CUTOFF_MS)
          .map((c) => c.id);
        const initialSet = new Set(olderIds);
        setViewedCompanyIds(initialSet);
        localStorage.setItem(VIEWED_STORAGE_KEY, JSON.stringify(Array.from(initialSet)));
      }
    } catch (e) {
      console.warn("Failed to initialize viewed companies:", e);
    }
  }, [companies]);

  // Strict Client-Side Admin / Designer Auth Verification
  const getLoginUrl = useCallback(() => {
    const isSubdomain =
      typeof window !== "undefined" &&
      (window.location.hostname.startsWith("admin.") ||
        window.location.hostname.startsWith("admin.localhost"));
    return isSubdomain ? "/login" : "/admin/login";
  }, []);

  useEffect(() => {
    const checkAdminAuth = async () => {
      try {
        const supabase = createClient();
        const {
          data: { user },
        } = await supabase.auth.getUser();

        if (!user) {
          router.replace(getLoginUrl());
          return;
        }

        let profile: any = null;
        const { data: profileWithRole, error: profileError } = await supabase
          .from("profiles")
          .select("is_admin, role")
          .eq("id", user.id)
          .maybeSingle();

        if (profileError) {
          console.warn("Could not check role column, checking is_admin:", profileError.message);
          const { data: fallbackProfile } = await supabase
            .from("profiles")
            .select("is_admin")
            .eq("id", user.id)
            .maybeSingle();
          profile = fallbackProfile;
        } else {
          profile = profileWithRole;
        }

        const isAdmin = Boolean(profile?.is_admin || profile?.role === "admin");
        const isDesigner = !isAdmin && profile?.role === "designer";
        const isStaff = isAdmin || isDesigner;

        if (!profile || !isStaff) {
          setUnauthorizedEmail(user.email || "Current User");
          setAuthLoading(false);
          return;
        }

        setUserRole(isDesigner ? "designer" : "admin");
        setAuthLoading(false);
      } catch (err) {
        console.error("Auth check failed:", err);
        router.replace(getLoginUrl());
      }
    };

    checkAdminAuth();
  }, [router, getLoginUrl]);

  const loadData = useCallback(async (options?: { silent?: boolean }) => {
    if (!options?.silent) {
      setLoading(true);
    }
    try {
      const res = await fetchAdminCompanies();
      const loadedCompanies = res.companies || [];
      setCompanies(loadedCompanies);
      setStats(res.stats);
      setSelectedCompany((prev) =>
        prev ? loadedCompanies.find((c) => c.id === prev.id) || prev : null
      );
    } catch (err: any) {
      // Not signed in: go to login. 403 (signed in, not staff) is shown by the auth check.
      if (err instanceof AdminApiError && err.status === 401) {
        router.replace(getLoginUrl());
        return;
      }
      console.error("Failed to load admin companies:", err);
    } finally {
      if (!options?.silent) {
        setLoading(false);
      }
    }
  }, [router, getLoginUrl]);

  // Start loading data right away, in parallel with the client-side role
  // check above. The API routes check staff access themselves, so nothing
  // leaks; the page still waits for the role check before showing anything.
  useEffect(() => {
    loadData();
    fetchAdminOrderCounts()
      .then((stats) => {
        setPendingOrdersCount(stats?.underReviewCount || 0);
      })
      .catch((e) => console.warn("Failed to load initial orders count:", e));
    fetchAffiliateCounts()
      .then((counts) => {
        if (counts?.pending !== undefined) {
          setPendingAffiliateCount(counts.pending);
        }
      })
      .catch(() => {});
  }, [loadData]);

  // Action Required count for the sidebar: load once, then every minute while the page is visible.
  useEffect(() => {
    if (authLoading || userRole !== "admin") return;
    const unsubscribe = subscribeActionItems((s) => setActionRequiredCount(s.openCount));
    const refresh = () => fetchActionItems().catch(() => {});
    refresh();
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, 60_000);
    return () => {
      unsubscribe();
      clearInterval(interval);
    };
  }, [authLoading, userRole]);

  // Back on the overview: refresh quietly (reuses data younger than the cache TTL).
  useTabReactivate(currentTab === "overview", () => {
    loadData({ silent: true });
  });

  // Once the dashboard is up, download the other tabs' code in the background.
  useEffect(() => {
    if (authLoading || userRole !== "admin") return;
    return preloadAllAdminTabsWhenIdle();
  }, [authLoading, userRole]);

  // Sign out handler
  const handleSignOut = async () => {
    await disablePush();
    const supabase = createClient();
    await supabase.auth.signOut();
    router.replace(getLoginUrl());
  };

  // Client-side filtering & sorting (All, Free Trial, Pro, Expired)
  const filteredCompanies = useMemo(() => {
    const matched = companies.filter((c) => {
      if (deferredSearch.trim()) {
        const query = deferredSearch.toLowerCase();
        const matchesName = c.businessName?.toLowerCase().includes(query);
        const matchesOwner = c.ownerName?.toLowerCase().includes(query);
        const matchesEmail = c.email?.toLowerCase().includes(query);
        const matchesPhone = c.phoneNumber?.toLowerCase().includes(query);
        const matchesSlug = c.slug?.toLowerCase().includes(query);
        const matchesUsername = c.username?.toLowerCase().includes(query);
        if (
          !matchesName &&
          !matchesOwner &&
          !matchesEmail &&
          !matchesPhone &&
          !matchesSlug &&
          !matchesUsername
        ) {
          return false;
        }
      }

      const validity = getDaysRemaining(c.membershipExpiresAt, c.subscriptionPlan);
      const isExp =
        !validity.isLifetime &&
        (validity.isExpired ||
          c.status === "expired" ||
          (c.membershipExpiresAt ? new Date(c.membershipExpiresAt).getTime() <= Date.now() : false));

      if (filters.tab === "trial") {
        if (c.subscriptionPlan !== "trial" || isExp) return false;
      } else if (filters.tab === "pro") {
        if (c.subscriptionPlan !== "pro" || isExp) return false;
      } else if (filters.tab === "expired") {
        if (!isExp) return false;
      }

      return true;
    });

    const sortBy = filters.sortBy || "recent";
    return [...matched].sort((a, b) => {
      if (sortBy === "a_z") {
        return (a.businessName || "").localeCompare(b.businessName || "");
      }
      if (sortBy === "z_a") {
        return (b.businessName || "").localeCompare(a.businessName || "");
      }
      if (sortBy === "profile_low" || sortBy === "profile_high") {
        const diff = (a.profileCompletionPercentage ?? 0) - (b.profileCompletionPercentage ?? 0);
        return sortBy === "profile_low" ? diff : -diff;
      }
      if (sortBy === "expiring_soon") {
        const aExp = a.membershipExpiresAt ? new Date(a.membershipExpiresAt).getTime() : Number.MAX_SAFE_INTEGER;
        const bExp = b.membershipExpiresAt ? new Date(b.membershipExpiresAt).getTime() : Number.MAX_SAFE_INTEGER;
        return aExp - bExp;
      }
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
  }, [companies, deferredSearch, filters.tab, filters.sortBy]);

  // Optimistic in-place update for zero latency & no full-page reloads
  const handleUpdateCompanyLocally = useCallback(
    (updated: Partial<Company> & { id: string }) => {
      setCompanies((prev) =>
        prev.map((c) => (c.id === updated.id ? { ...c, ...updated } : c))
      );
      setSelectedCompany((prev) =>
        prev && prev.id === updated.id ? { ...prev, ...updated } : prev
      );
    },
    []
  );

  // Open detail modal and mark company as viewed (removes highlight like an unread mail)
  const handleSelectCompany = (
    company: Company,
    initialTab?: DetailTab,
    focus?: { employeeId?: string; backLabel?: string }
  ) => {
    if (!viewedCompanyIds.has(company.id)) {
      setViewedCompanyIds((prev) => {
        const next = new Set(prev);
        next.add(company.id);
        try {
          localStorage.setItem(VIEWED_STORAGE_KEY, JSON.stringify(Array.from(next)));
        } catch (e) {
          console.warn("Failed to save viewed companies:", e);
        }
        return next;
      });
    }
    setDetailInitialTab(initialTab);
    setDetailInitialEmployeeId(focus?.employeeId);
    setDetailBackLabel(focus?.backLabel);
    setSelectedCompany(company);
    setIsDetailOpen(true);
  };

  /**
   * Take the admin to where a notification / action item is handled.
   * Returns true when it opened the company details (which sit on top of the current tab).
   */
  const openNotificationTarget = (n: StaffNotificationItem | ActionItem, backLabel?: string): boolean => {
    if (n.entity_type === "affiliate_request") {
      goToTab("affiliate_requests");
      return false;
    }
    if (n.entity_type === "withdrawal") {
      goToTab("campaigns");
      return false;
    }
    if (n.profile_id) {
      const match = companies.find((c) => c.id === n.profile_id);
      if (match) {
        handleSelectCompany(match, detailTabFor(n.event_type), {
          employeeId: n.entity_type === "employee" && n.entity_id ? n.entity_id : undefined,
          backLabel,
        });
        return true;
      }
    }
    if (n.entity_type === "order") {
      goToTab("orders");
    }
    return false;
  };

  const handleSelectNotification = (n: StaffNotificationItem, source: NotificationSource) => {
    const openedDetails = openNotificationTarget(n, "Back to notifications");
    setReturnToNotifications(openedDetails ? source : null);
  };

  const handleOpenActionItem = (item: ActionItem) => {
    if (!item.is_read) markActionItemRead(item.id);
    setReturnToNotifications(null);
    openNotificationTarget(item, "Back to Action Required");
  };

  // Trigger delete modal
  const handleDeleteRequest = (company: Company, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setDeleteTarget(company);
    setIsDeleteOpen(true);
  };

  // Urgent operational radar: expiring in <= 3 days or follow-ups due today / tomorrow
  const urgentOpsAlerts = useMemo(() => {
    const nowMs = Date.now();
    const threeDaysMs = 3 * 86_400_000;
    const twoDaysMs = 2 * 86_400_000;
    const expiring3d: Company[] = [];
    const followupsDue: Company[] = [];

    for (const c of companies) {
      if ((c.subscriptionPlan === "pro" || c.subscriptionPlan === "trial") && c.membershipExpiresAt) {
        const diff = new Date(c.membershipExpiresAt).getTime() - nowMs;
        if (diff > 0 && diff <= threeDaysMs) {
          expiring3d.push(c);
        }
      }
      if (c.nextFollowupAt) {
        const fDiff = new Date(c.nextFollowupAt).getTime() - nowMs;
        if (fDiff <= twoDaysMs) {
          followupsDue.push(c);
        }
      }
    }
    return { expiring3d, followupsDue };
  }, [companies]);

  // If verifying authentication, show loading state
  if (authLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--background)]">
        <div className="flex flex-col items-center gap-3 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-[5px] bg-[var(--foreground)] text-[var(--background)]">
            <Shield size={22} />
          </div>
          <Loader2 size={24} className="animate-spin text-[var(--foreground)]" />
          <p className="font-mono text-xs font-medium text-[var(--muted-foreground)]">
            Verifying administrator credentials...
          </p>
        </div>
      </div>
    );
  }

  // Access Denied / Unauthorized Screen
  if (unauthorizedEmail) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--background)] p-4">
        <div className="max-w-md w-full rounded-[5px] border border-rose-500/20 bg-rose-500/5 p-6 text-center space-y-4">
          <Shield size={36} className="mx-auto text-rose-500" />
          <div>
            <h3 className="font-headline text-lg font-bold text-[var(--foreground)]">
              Access Restricted
            </h3>
            <p className="text-xs text-[var(--muted-foreground)] mt-1">
              User <span className="font-semibold text-[var(--foreground)]">{unauthorizedEmail}</span> does not have staff or administrator privileges.
            </p>
          </div>
          <button
            onClick={handleSignOut}
            className="w-full rounded-[5px] bg-[var(--foreground)] py-2 text-xs font-semibold text-[var(--background)] hover:opacity-90 transition-opacity"
          >
            Sign in with a different account
          </button>
        </div>
      </div>
    );
  }

  // Designer Studio (Read-only order assets & QR downloads)
  if (userRole === "designer") {
    return <DesignerDashboardView />;
  }

  return (
    <div className="flex h-screen w-full overflow-hidden bg-[var(--background)] text-[var(--foreground)]">
      {/* Isolated Admin Sidebar (Fixed, non-scrolling) */}
      <AdminSidebar
        currentTab={currentTab}
        onTabChange={goToTab}
        onTabIntent={prefetchAdminTab}
        onSignOut={handleSignOut}
        ordersPendingCount={pendingOrdersCount}
        affiliatePendingCount={pendingAffiliateCount}
        actionRequiredCount={actionRequiredCount}
      />

      {/* Main Admin Content Area. Each tab mounts on first visit and then stays
          mounted; inactive tabs are hidden with display:none. */}
      {visitedTabs.has("action_required") && (
        <div className={currentTab === "action_required" ? "flex flex-1 flex-col h-full min-h-0 min-w-0 overflow-y-scroll" : "hidden"}>
          <ActionRequiredView
            isActive={currentTab === "action_required"}
            onOpenItem={handleOpenActionItem}
          />
        </div>
      )}
      {visitedTabs.has("orders") && (
        <div className={currentTab === "orders" ? "contents" : "hidden"}>
          <AdminOrdersView
            onOrderCountUpdate={setPendingOrdersCount}
            isActive={currentTab === "orders"}
          />
        </div>
      )}
      {visitedTabs.has("campaigns") && (
        <div className={currentTab === "campaigns" ? "flex flex-1 flex-col h-full min-h-0 min-w-0 overflow-y-scroll" : "hidden"}>
          <AdminCampaignsView isActive={currentTab === "campaigns"} />
        </div>
      )}
      {visitedTabs.has("affiliate_requests") && (
        <div className={currentTab === "affiliate_requests" ? "flex flex-1 flex-col h-full min-h-0 min-w-0 overflow-y-scroll" : "hidden"}>
          <AffiliateRequestsView
            onPendingCountChange={setPendingAffiliateCount}
            isActive={currentTab === "affiliate_requests"}
          />
        </div>
      )}
      {visitedTabs.has("staff") && (
        <div className={currentTab === "staff" ? "flex flex-1 flex-col h-full min-h-0 min-w-0 overflow-y-scroll" : "hidden"}>
          <StaffAccountsView isActive={currentTab === "staff"} />
        </div>
      )}
      {/* Overview (always mounted) */}
      <div className={currentTab === "overview" ? "flex flex-1 flex-col h-screen overflow-y-scroll min-w-0" : "hidden"}>
          <AdminHeader
            onRefresh={loadData}
            loading={loading}
            totalCompaniesCount={stats.totalCompanies}
            onSelectNotification={handleSelectNotification}
            reopenNotifications={reopenNotifications}
          />

          <main className="flex-1 space-y-6 p-6 w-full pb-16">
            {/* Operational Alert Radar: <=3d Expiries & Today/Tomorrow Follow-ups */}
            {(urgentOpsAlerts.expiring3d.length > 0 || urgentOpsAlerts.followupsDue.length > 0) && (
              <div className="rounded-[5px] border border-[var(--border)] bg-[var(--card)] p-3.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-[var(--foreground)]">
                    Action Radar — Expiring Within 3 Days &amp; Upcoming Follow-Ups
                  </span>
                  <span className="font-mono text-[10px] text-[var(--muted-foreground)]">
                    {urgentOpsAlerts.expiring3d.length} expiring ≤3d • {urgentOpsAlerts.followupsDue.length} follow-up{urgentOpsAlerts.followupsDue.length === 1 ? "" : "s"} due
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {urgentOpsAlerts.expiring3d.slice(0, 6).map((c) => {
                    const days = Math.max(0, Math.ceil((new Date(c.membershipExpiresAt!).getTime() - Date.now()) / 86_400_000));
                    return (
                      <button
                        key={`exp-${c.id}`}
                        type="button"
                        onClick={() => handleSelectCompany(c)}
                        className="rounded-[4px] border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] font-medium text-[var(--foreground)] hover:bg-amber-500/20 transition-colors cursor-pointer"
                      >
                        {c.businessName} · {days}d left
                      </button>
                    );
                  })}
                  {urgentOpsAlerts.followupsDue.slice(0, 6).map((c) => (
                    <button
                      key={`fu-${c.id}`}
                      type="button"
                      onClick={() => handleSelectCompany(c)}
                      className="rounded-[4px] border border-[var(--border)] bg-[var(--accent)] px-2 py-1 text-[11px] font-medium text-[var(--foreground)] hover:border-[var(--foreground)] transition-colors cursor-pointer"
                    >
                      Follow-up: {c.businessName} ({new Date(c.nextFollowupAt!).toLocaleDateString("en-IN", { day: "numeric", month: "short" })})
                    </button>
                  ))}
                </div>
              </div>
            )}
            {/* Top 4 KPI Metrics Cards */}
            <KpiMetricsGrid
              stats={stats}
              loading={loading}
              activeView={activeView}
              onSelectView={setActiveView}
            />

            {/* Contextual Banner if filtered to a specific summary card view */}
            {activeView !== "all" && (
              <div className="flex items-center justify-between rounded-[5px] border border-[var(--border)] bg-[var(--accent)]/40 px-4 py-2 text-xs">
                <span className="font-medium text-[var(--foreground)]">
                  Viewing:{" "}
                  <span className="font-semibold">
                    {activeView === "active_trials"
                      ? "Active 100-Day Free Trials"
                      : activeView === "upcoming_renewals"
                      ? "Upcoming Renewals (Next 30 Days)"
                      : activeView === "expired"
                      ? "Expired Cards"
                      : "Filtered Cards"}
                  </span>
                </span>
                <button
                  onClick={() => setActiveView("all")}
                  className="font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)] underline"
                >
                  Clear KPI Filter
                </button>
              </div>
            )}

            {/* KPI Drilldown Views vs Unified Table */}
            {activeView === "active_trials" ? (
              <FreeTrialsTable
                companies={companies.filter((c) => c.subscriptionPlan === "trial")}
                loading={loading}
                onSelectCompany={handleSelectCompany}
                onRefresh={loadData}
              />
            ) : activeView === "upcoming_renewals" ? (
              <UpcomingRenewalsTable
                companies={companies}
                loading={loading}
                onSelectCompany={handleSelectCompany}
                onRefresh={loadData}
              />
            ) : activeView === "expired" ? (
              <ExpiredCardsTable
                companies={companies}
                loading={loading}
                onSelectCompany={handleSelectCompany}
              />
            ) : (
              /* Unified Companies Registry & Controls (All, Free Trial, Pro, Expired) */
              <div className="space-y-4">
                <CompanyFiltersBar
                  filters={filters}
                  onChange={setFilters}
                  totalFiltered={filteredCompanies.length}
                />

                <CompaniesTable
                  companies={filteredCompanies}
                  loading={loading}
                  viewedCompanyIds={viewedCompanyIds}
                  onSelectCompany={handleSelectCompany}
                  onDeleteCompany={handleDeleteRequest}
                />
              </div>
            )}
          </main>
        </div>

      {/* Drill-down Modal (chunk loads the first time a company is opened) */}
      {(isDetailOpen || selectedCompany) && (
      <CompanyDetailModal
        isOpen={isDetailOpen}
        onClose={() => {
          setIsDetailOpen(false);
          setSelectedCompany(null);
          setDetailInitialTab(undefined);
          setDetailInitialEmployeeId(undefined);
          setDetailBackLabel(undefined);
          if (returnToNotifications) {
            setReopenNotifications({ source: returnToNotifications, nonce: Date.now() });
            setReturnToNotifications(null);
          }
        }}
        company={selectedCompany}
        initialTab={detailInitialTab}
        initialEmployeeId={detailInitialEmployeeId}
        backLabel={detailBackLabel}
        onRefresh={() => loadData({ silent: true })}
        onUpdateCompany={handleUpdateCompanyLocally}
        userRole={userRole}
      />
      )}

      {/* Delete Confirmation Modal */}
      <DeleteCompanyModal
        isOpen={isDeleteOpen}
        onClose={() => {
          setIsDeleteOpen(false);
          setDeleteTarget(null);
        }}
        company={deleteTarget}
        onSuccess={loadData}
      />
    </div>
  );
};
