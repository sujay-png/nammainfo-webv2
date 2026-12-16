import type { Profile } from "@/lib/supabase/types";
import type { AdminEmployee } from "../../employee/model/types";

export type AccountStatus = "active" | "suspended" | "expired" | "pending";
export type SubscriptionPlanType = "free" | "pro" | "trial";

export interface Company {
  id: string;
  businessName: string;
  ownerName: string;
  email: string | null;
  phone: string | null;
  phoneNumber?: string | null;
  username: string | null;
  slug: string;
  status: AccountStatus;
  subscriptionPlan: SubscriptionPlanType;
  primaryCardCount: number;
  purchasedIdCount: number;
  assignedIdCount: number;
  totalCardsIssued: number;
  subscriptionStartedAt: string | null;
  membershipExpiresAt: string | null;
  createdAt: string;
  avatarUrl: string | null;
  logoUrl: string | null;
  followUpStatus?: "unattended" | "attended" | null;
  followUpNotes?: string | null;

  // 100-Day Free Trial & Milestone Follow-ups
  trialStatus?: "none" | "pending_approval" | "approved" | "rejected" | null;
  trialCouponCode?: string | null;
  trialRequestedAt?: string | null;
  trialApprovedAt?: string | null;
  trialExtensionDays?: number;
  trialFollowUpMilestone?: number;
  trialFollowUpStatus?: "unattended" | "attended" | null;
  trialFollowUpNotes?: string | null;
  profileCompletionPercentage?: number;
  /** Labels of the profile items still missing (same checklist owners see). */
  profileCompletionMissing?: string[];
  role?: "user" | "admin" | "designer" | "campaign_manager" | "partner" | null;
  isCampaignManager?: boolean;
  referredBy?: string | null;
  referredByCode?: string | null;
  referredByName?: string | null;
  defaultCardTemplateUrl?: string | null;
  nextFollowupAt?: string | null;
  nextFollowupNote?: string | null;
  cardProcess?: Record<
    string,
    {
      completed?: boolean;
      updated_at?: string | null;
      updated_by_id?: string | null;
      updated_by_role?: string | null;
      updated_by_name?: string | null;
    }
  >;
  employees?: AdminEmployee[];
}

export interface CompanyWithEmployees extends Company {
  employees: AdminEmployee[];
}

export type CompanyFilterTab = "all" | "trial" | "pro" | "expired";
export type CompanySortOption = "recent" | "a_z" | "z_a" | "expiring_soon" | "profile_low" | "profile_high";

export interface CompanyFilters {
  search: string;
  tab: CompanyFilterTab;
  sortBy?: CompanySortOption;
}

export interface AdminStats {
  totalCardsInUse: number;
  upcomingRenewalsCount: number;
  expiredCardsCount: number;
  lostCardsCount: number;
  totalCompanies: number;
  premiumCompaniesCount: number;
  totalCardsIssued: number;
  totalPrimaryCards: number;
  totalEmployeeIds: number;
  totalPurchasedIds: number;
  totalAssignedIds: number;
  expiringSoonCount: number;
  suspendedCount: number;
  pendingTrialsCount: number;
  activeTrialsCount: number;
}
