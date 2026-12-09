// Warms admin tabs before they are opened: the JS chunk (same import paths as
// the next/dynamic calls in AdminDashboardView, so webpack reuses the chunk)
// and, on hover, the tab's data via the cached API helpers.

import { fetchAdminOrders } from "@/admin/entities/order/api/order-api";
import { fetchAffiliateRequests } from "@/admin/entities/affiliate/api/affiliate-api";
import { fetchStaffAccounts } from "@/admin/entities/staff/api/staff-api";
import { fetchActionItems } from "@/admin/entities/action-item/api/action-items-api";

export type AdminTab = "overview" | "action_required" | "orders" | "campaigns" | "affiliate_requests" | "staff";

const codeLoaders: Record<Exclude<AdminTab, "overview">, () => Promise<unknown>> = {
  action_required: () => import("@/admin/views/ActionRequiredView"),
  orders: () => import("@/admin/views/AdminOrdersView"),
  campaigns: () => import("@/admin/views/AdminCampaignsView"),
  affiliate_requests: () => import("@/admin/views/AffiliateRequestsView"),
  staff: () => import("@/admin/widgets/staff-accounts/ui/StaffAccountsView"),
};

const dataLoaders: Record<Exclude<AdminTab, "overview">, () => Promise<unknown>> = {
  action_required: () => fetchActionItems(),
  orders: () => fetchAdminOrders(),
  campaigns: () =>
    import("@/admin/views/AdminCampaignsView").then((m) => m.prefetchCampaigns()),
  affiliate_requests: () => fetchAffiliateRequests(),
  staff: () => fetchStaffAccounts(),
};

const ignore = () => {};

/** Download a tab's code only. Safe to call many times. */
export function preloadAdminTabCode(tab: string) {
  const load = codeLoaders[tab as keyof typeof codeLoaders];
  if (load) load().catch(ignore);
}

/** Download a tab's code and start its data request (shared with the tab via the API caches). */
export function prefetchAdminTab(tab: string) {
  preloadAdminTabCode(tab);
  const load = dataLoaders[tab as keyof typeof dataLoaders];
  if (load) load().catch(ignore);
}

/** Preload every tab's code once the browser is idle. Returns a cancel function. */
export function preloadAllAdminTabsWhenIdle(): () => void {
  const run = () => Object.keys(codeLoaders).forEach(preloadAdminTabCode);
  if (typeof window === "undefined") return ignore;
  if ("requestIdleCallback" in window) {
    const id = window.requestIdleCallback(run, { timeout: 3000 });
    return () => window.cancelIdleCallback(id);
  }
  const id = setTimeout(run, 1500);
  return () => clearTimeout(id);
}
