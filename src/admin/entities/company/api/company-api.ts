import type {
  Company,
  CompanyWithEmployees,
  AdminStats,
  AccountStatus,
} from "../model/types";

export interface CompaniesResponse {
  companies: Company[];
  stats: AdminStats;
  /** True when each company carries its `employees` list (always for designers). */
  includesEmployees?: boolean;
}

/** Error from an admin API call, carrying the HTTP status (401/403 = not signed in / not staff). */
export class AdminApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
    this.name = "AdminApiError";
  }
}

// Two cache entries: the plain list, and the list with team members
// (`includeEmployees`, used by the designer workspace). A response that
// already includes team members (the server always sends them to
// designers) fills both entries, so a designer needs only one request.
type CompaniesCacheKey = "plain" | "withEmployees";
const companiesCache = new Map<CompaniesCacheKey, { data: CompaniesResponse; timestamp: number }>();
const companiesInFlight = new Map<CompaniesCacheKey, Promise<CompaniesResponse>>();
const COMPANIES_CACHE_TTL_MS = 30_000; // 30 seconds in-memory cache
// Bumped on invalidation so a request started before it can't refill the cache.
let companiesCacheGeneration = 0;

export function invalidateCompaniesCache() {
  companiesCache.clear();
  companiesInFlight.clear();
  companiesCacheGeneration++;
}

function requestCompanies(key: CompaniesCacheKey): Promise<CompaniesResponse> {
  const generation = companiesCacheGeneration;
  const promise = (async () => {
    const res = await fetch(
      key === "withEmployees" ? "/api/admin/companies?include=employees" : "/api/admin/companies",
      {
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
      }
    );

    if (!res.ok) {
      const errorData = await res.json().catch(() => ({}));
      throw new AdminApiError(errorData.error || "Failed to load companies", res.status);
    }

    const data: CompaniesResponse = await res.json();
    if (generation === companiesCacheGeneration) {
      const entry = { data, timestamp: Date.now() };
      companiesCache.set(key, entry);
      if (data.includesEmployees) companiesCache.set("withEmployees", entry);
      if (key === "withEmployees") companiesCache.set("plain", entry);
    }
    return data;
  })().finally(() => {
    if (companiesInFlight.get(key) === promise) companiesInFlight.delete(key);
  });
  companiesInFlight.set(key, promise);
  return promise;
}

export async function fetchAdminCompanies(
  forceRefresh = false,
  options?: { includeEmployees?: boolean }
): Promise<CompaniesResponse> {
  const key: CompaniesCacheKey = options?.includeEmployees ? "withEmployees" : "plain";

  if (!forceRefresh) {
    const cached = companiesCache.get(key);
    if (cached && Date.now() - cached.timestamp < COMPANIES_CACHE_TTL_MS) {
      return cached.data;
    }
  }

  // Join a request for the same list that is already on its way.
  const sameInFlight = companiesInFlight.get(key);
  if (sameInFlight) return sameInFlight;

  // A list with team members also serves a plain request, and a plain
  // request made by a designer comes back with team members.
  const otherInFlight = companiesInFlight.get(key === "plain" ? "withEmployees" : "plain");
  if (otherInFlight) {
    try {
      const data = await otherInFlight;
      if (key === "plain" || data.includesEmployees) return data;
    } catch {
      // Fall through to a request of our own.
    }
  }

  return requestCompanies(key);
}

const companyDetailsCache = new Map<string, { data: CompanyWithEmployees; timestamp: number }>();
const CACHE_TTL_MS = 60_000; // 60 seconds

export function invalidateCompanyDetailsCache(companyId?: string) {
  if (companyId) {
    companyDetailsCache.delete(companyId);
  } else {
    companyDetailsCache.clear();
  }
}

export async function fetchCompanyDetails(
  companyId: string,
  bypassCache = false
): Promise<CompanyWithEmployees> {
  if (!bypassCache) {
    const cached = companyDetailsCache.get(companyId);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
      return cached.data;
    }
  }

  const res = await fetch(`/api/admin/companies/${companyId}`, {
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || "Failed to load company details");
  }

  const data = await res.json();
  companyDetailsCache.set(companyId, { data: data.company, timestamp: Date.now() });
  return data.company;
}

export async function toggleCompanySuspension(
  companyId: string,
  targetStatus: AccountStatus
): Promise<{ success: boolean; status: AccountStatus }> {
  const res = await fetch(`/api/admin/companies/${companyId}/suspend`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: targetStatus }),
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || "Failed to toggle suspension status");
  }

  invalidateCompanyDetailsCache(companyId);
  invalidateCompaniesCache();
  return res.json();
}

export async function deleteCompany(companyId: string): Promise<{ success: boolean }> {
  const res = await fetch(`/api/admin/companies/${companyId}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || "Failed to delete company");
  }

  invalidateCompanyDetailsCache(companyId);
  invalidateCompaniesCache();
  return res.json();
}

export async function updateCompanyValidity(
  companyId: string,
  updates: {
    subscriptionStartedAt?: string | null;
    membershipExpiresAt?: string | null;
    primaryCardCount?: number;
    purchasedIdCount?: number;
    subscriptionPlan?: string;
  }
): Promise<{ success: boolean }> {
  const res = await fetch(`/api/admin/companies/${companyId}/validity`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(updates),
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || "Failed to update validity and plan");
  }

  invalidateCompanyDetailsCache(companyId);
  invalidateCompaniesCache();
  return res.json();
}

export async function updateEmployeeValidity(
  employeeId: string,
  updates: {
    isPremium?: boolean;
    plan?: "free" | "pro" | "trial";
    subscriptionStartedAt?: string | null;
    subscriptionExpiresAt?: string | null;
    status?: string;
  }
): Promise<{ success: boolean }> {
  const res = await fetch(`/api/admin/employees/${employeeId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(updates),
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || "Failed to update employee");
  }

  invalidateCompanyDetailsCache();
  return res.json();
}

export async function updateCompanyCardProcessStep(
  companyId: string,
  stepKey: string,
  completed: boolean,
  date?: string
): Promise<{ success: boolean; cardProcess: any }> {
  const res = await fetch(`/api/admin/companies/${companyId}/card-process`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ stepKey, completed, date }),
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || "Failed to update milestone");
  }

  invalidateCompanyDetailsCache(companyId);
  invalidateCompaniesCache();
  return res.json();
}

export async function updateEmployeeCardProcessStep(
  companyId: string,
  employeeId: string,
  stepKey: string,
  completed: boolean,
  date?: string
): Promise<{ success: boolean; cardProcess: any }> {
  const res = await fetch(`/api/admin/companies/${companyId}/employees/${employeeId}/card-process`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ stepKey, completed, date }),
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || "Failed to update team member status");
  }

  invalidateCompanyDetailsCache(companyId);
  return res.json();
}

export async function updateCompanyFollowUp(
  companyId: string,
  updates: {
    status?: "unattended" | "attended";
    notes?: string;
  }
): Promise<{ success: boolean }> {
  const res = await fetch(`/api/admin/companies/${companyId}/followup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(updates),
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || "Failed to update follow-up");
  }

  invalidateCompanyDetailsCache(companyId);
  return res.json();
}

export async function bulkUpdateEmployees(
  companyId: string,
  action: "set_pro" | "set_lifetime" | "set_free",
  daysRemaining?: number,
  employeeIds?: string[]
): Promise<{ success: boolean }> {
  const res = await fetch(`/api/admin/companies/${companyId}/validity`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      subscriptionPlan:
        action === "set_pro" ? "pro" : action === "set_lifetime" ? "lifetime" : "free",
    }),
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || "Failed to update employee plan");
  }

  invalidateCompanyDetailsCache(companyId);
  return res.json();
}

/* ------------------------------------------------------------------ */
/*  Free Trial APIs (100 Days, Custom Extensions, Milestones)          */
/* ------------------------------------------------------------------ */

export async function approveFreeTrial(
  companyId: string
): Promise<{ success: boolean; membershipExpiresAt: string; message: string }> {
  const res = await fetch("/api/admin/trial/approve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ companyId }),
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || "Failed to approve Free Trial");
  }

  invalidateCompanyDetailsCache(companyId);
  return res.json();
}

export async function extendFreeTrial(
  companyId: string,
  extensionDays: number
): Promise<{ success: boolean; newExpiry: string; totalExtensionDays: number; message: string }> {
  const res = await fetch("/api/admin/trial/extend", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ companyId, extensionDays }),
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || "Failed to extend Free Trial");
  }

  invalidateCompanyDetailsCache(companyId);
  return res.json();
}

export async function updateTrialFollowUp(
  companyId: string,
  updates: {
    status?: "unattended" | "attended";
    notes?: string;
    milestone?: number;
  }
): Promise<{ success: boolean }> {
  const res = await fetch("/api/admin/trial/follow-up", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ companyId, ...updates }),
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || "Failed to update trial follow-up");
  }

  invalidateCompanyDetailsCache(companyId);
  return res.json();
}

export async function rejectFreeTrial(
  companyId: string,
  reason?: string
): Promise<{ success: boolean }> {
  const res = await fetch("/api/admin/trial/reject", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ companyId, reason }),
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || "Failed to reject Free Trial");
  }

  invalidateCompanyDetailsCache(companyId);
  return res.json();
}
