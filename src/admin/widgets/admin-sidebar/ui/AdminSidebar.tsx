import React from "react";
import { Building2, Package, UserPlus, LogOut, Handshake, UserCheck, ClipboardCheck } from "lucide-react";

interface AdminSidebarProps {
  currentTab: string;
  onTabChange: (tab: string) => void;
  /** Hover / focus on a nav item: lets the dashboard prefetch that tab. */
  onTabIntent?: (tab: string) => void;
  onSignOut?: () => void;
  ordersPendingCount?: number;
  affiliatePendingCount?: number;
  /** Action Required items not yet marked done. */
  actionRequiredCount?: number;
}

export const AdminSidebar: React.FC<AdminSidebarProps> = ({
  currentTab,
  onTabChange,
  onTabIntent,
  onSignOut,
  ordersPendingCount = 0,
  affiliatePendingCount = 0,
  actionRequiredCount = 0,
}) => {
  return (
    <aside className="flex flex-col w-64 h-screen border-r border-[var(--border)] bg-[var(--card)] p-5 shrink-0 justify-between select-none">
      {/* Top / Nav Area */}
      <div>
        {/* Brand */}
        <div className="pb-6 border-b border-[var(--border)]">
          <h1 className="font-headline text-base font-bold text-[var(--foreground)] tracking-tight">
            Namma Info
          </h1>
          <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted-foreground)] block mt-0.5">
            Admin Console
          </span>
        </div>

        {/* Navigation Links */}
        <nav className="mt-6 space-y-1">
          {/* Companies & Subscriptions */}
          <button
            onClick={() => onTabChange("overview")}
            onMouseEnter={() => onTabIntent?.("overview")}
            onFocus={() => onTabIntent?.("overview")}
            className={`flex w-full items-center gap-3 rounded-[5px] px-3 py-2 text-xs font-medium cursor-pointer ${
              currentTab === "overview"
                ? "bg-[var(--foreground)] text-[var(--background)]"
                : "text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
            }`}
          >
            <Building2 size={15} />
            <span>Companies & Subscriptions</span>
          </button>

          {/* Action Required (payments, trial requests, card details to handle) */}
          <button
            onClick={() => onTabChange("action_required")}
            onMouseEnter={() => onTabIntent?.("action_required")}
            onFocus={() => onTabIntent?.("action_required")}
            className={`flex w-full items-center justify-between rounded-[5px] px-3 py-2 text-xs font-medium cursor-pointer ${
              currentTab === "action_required"
                ? "bg-[var(--foreground)] text-[var(--background)]"
                : "text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
            }`}
          >
            <div className="flex items-center gap-3">
              <ClipboardCheck size={15} />
              <span>Action Required</span>
            </div>
            {actionRequiredCount > 0 && (
              <span
                className={`font-mono text-[10px] font-bold px-1.5 py-0.5 rounded-[4px] border ${
                  currentTab === "action_required"
                    ? "border-[var(--background)]/30 bg-[var(--background)] text-[var(--foreground)]"
                    : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)]"
                }`}
              >
                {actionRequiredCount}
              </span>
            )}
          </button>

          {/* Orders & Fulfillment */}
          <button
            onClick={() => onTabChange("orders")}
            onMouseEnter={() => onTabIntent?.("orders")}
            onFocus={() => onTabIntent?.("orders")}
            className={`flex w-full items-center justify-between rounded-[5px] px-3 py-2 text-xs font-medium cursor-pointer ${
              currentTab === "orders"
                ? "bg-[var(--foreground)] text-[var(--background)]"
                : "text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
            }`}
          >
            <div className="flex items-center gap-3">
              <Package size={15} />
              <span>Card Orders</span>
            </div>
            {ordersPendingCount > 0 && (
              <span className={`font-mono text-[10px] font-bold px-1.5 py-0.5 rounded-[4px] ${
                currentTab === "orders"
                  ? "bg-[var(--background)] text-[var(--foreground)]"
                  : "bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/25"
              }`}>
                {ordersPendingCount}
              </span>
            )}
          </button>

          {/* Partner Program */}
          <button
            onClick={() => onTabChange("campaigns")}
            onMouseEnter={() => onTabIntent?.("campaigns")}
            onFocus={() => onTabIntent?.("campaigns")}
            className={`flex w-full items-center gap-3 rounded-[5px] px-3 py-2 text-xs font-medium cursor-pointer ${
              currentTab === "campaigns"
                ? "bg-[var(--foreground)] text-[var(--background)]"
                : "text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
            }`}
          >
            <Handshake size={15} />
            <span>Partners</span>
          </button>

          {/* Affiliate Requests */}
          <button
            onClick={() => onTabChange("affiliate_requests")}
            onMouseEnter={() => onTabIntent?.("affiliate_requests")}
            onFocus={() => onTabIntent?.("affiliate_requests")}
            className={`flex w-full items-center justify-between rounded-[5px] px-3 py-2 text-xs font-medium cursor-pointer ${
              currentTab === "affiliate_requests"
                ? "bg-[var(--foreground)] text-[var(--background)]"
                : "text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
            }`}
          >
            <div className="flex items-center gap-3">
              <UserCheck size={15} />
              <span>Affiliate Requests</span>
            </div>
            {affiliatePendingCount > 0 && (
              <span
                className={`font-mono text-[10px] font-bold px-1.5 py-0.5 rounded-[4px] border ${
                  currentTab === "affiliate_requests"
                    ? "border-[var(--background)]/30 bg-[var(--background)] text-[var(--foreground)]"
                    : "border-[var(--border)] bg-[var(--background)] text-[var(--foreground)]"
                }`}
              >
                {affiliatePendingCount}
              </span>
            )}
          </button>

          {/* Account Creation (Staff Management) */}
          <button
            onClick={() => onTabChange("staff")}
            onMouseEnter={() => onTabIntent?.("staff")}
            onFocus={() => onTabIntent?.("staff")}
            className={`flex w-full items-center gap-3 rounded-[5px] px-3 py-2 text-xs font-medium cursor-pointer ${
              currentTab === "staff"
                ? "bg-[var(--foreground)] text-[var(--background)]"
                : "text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
            }`}
          >
            <UserPlus size={15} />
            <span>Account Creation</span>
          </button>
        </nav>
      </div>

      {/* Footer / Log Out Only */}
      {onSignOut && (
        <div className="border-t border-[var(--border)] pt-4">
          <button
            onClick={onSignOut}
            className="flex w-full items-center justify-between rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs font-medium text-[var(--muted-foreground)] hover:text-red-600 dark:hover:text-red-400 hover:bg-[var(--accent)] transition-colors cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <LogOut size={14} />
              <span>Log Out</span>
            </span>
          </button>
        </div>
      )}
    </aside>
  );
};
