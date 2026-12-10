export type EmployeeIdStatus = "active" | "suspended" | "unassigned";

export interface AdminEmployee {
  id: string;
  ownerId: string;
  name: string;
  designation: string;
  email: string | null;
  phone: string | null;
  slug: string;
  avatarUrl: string | null;
  coverUrl: string | null;
  isActive: boolean;
  isPremium: boolean;
  plan?: "free" | "pro" | "trial";
  subscriptionStartedAt: string | null;
  subscriptionExpiresAt: string | null;
  status: EmployeeIdStatus;
  createdAt: string;
  /** Card status steps for this team member (same keys as the company's cardProcess). */
  cardProcess?: Record<string, any>;
  /** Card bought within 1 hour of the primary card: its status follows the primary card. */
  boughtWithPrimary?: boolean;
}
