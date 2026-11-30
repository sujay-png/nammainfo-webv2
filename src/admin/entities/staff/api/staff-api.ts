// Staff accounts list with a short cache and in-flight sharing, so a hover
// prefetch and the Staff tab opening share one request.

export interface StaffAccount {
  id: string;
  email: string;
  name: string;
  role: "admin" | "designer" | "campaign_manager" | "partner";
  isAdmin: boolean;
  isCampaignManager?: boolean;
  isPartner?: boolean;
  createdAt: string;
  status: string;
}

const STAFF_CACHE_TTL_MS = 30_000;
let staffCache: { data: StaffAccount[]; timestamp: number } | null = null;
let staffInFlight: Promise<StaffAccount[]> | null = null;
let staffCacheGeneration = 0;

export function invalidateStaffCache() {
  staffCache = null;
  staffInFlight = null;
  staffCacheGeneration++;
}

export function peekStaffCache(): StaffAccount[] | null {
  return staffCache?.data ?? null;
}

export async function fetchStaffAccounts(forceRefresh = false): Promise<StaffAccount[]> {
  if (!forceRefresh && staffCache && Date.now() - staffCache.timestamp < STAFF_CACHE_TTL_MS) {
    return staffCache.data;
  }
  if (!forceRefresh && staffInFlight) {
    return staffInFlight;
  }

  const generation = staffCacheGeneration;
  const promise = (async () => {
    const res = await fetch("/api/admin/staff", { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Failed to load staff accounts");
    const list: StaffAccount[] = data.staff || [];
    if (generation === staffCacheGeneration) {
      staffCache = { data: list, timestamp: Date.now() };
    }
    return list;
  })().finally(() => {
    if (staffInFlight === promise) staffInFlight = null;
  });

  staffInFlight = promise;
  return promise;
}
