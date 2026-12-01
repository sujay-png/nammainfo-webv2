export interface AffiliateRequestItem {
  id: string;
  userId: string;
  applicantType: "owner" | "employee";
  employeeId: string | null;
  ownerId: string | null;
  fullName: string;
  businessName: string | null;
  designation: string | null;
  email: string;
  phone: string | null;
  note: string | null;
  status: "pending" | "approved" | "rejected";
  rejectionReason: string | null;
  reviewedAt: string | null;
  createdAt: string;
  subscriptionPlan: string;
  publicSlug: string | null;
}

export interface AffiliateCounts {
  pending: number;
  approved: number;
  rejected: number;
  total: number;
}

export interface AffiliateRequestsResponse {
  requests: AffiliateRequestItem[];
  counts: AffiliateCounts;
}

const AFFILIATE_CACHE_TTL_MS = 30_000;
let affiliateCache: { data: AffiliateRequestsResponse; timestamp: number } | null = null;
let affiliateInFlight: Promise<AffiliateRequestsResponse> | null = null;
let affiliateCountsInFlight: Promise<AffiliateCounts> | null = null;
let affiliateCacheGeneration = 0;

export function invalidateAffiliateRequestsCache() {
  affiliateCache = null;
  affiliateInFlight = null;
  affiliateCountsInFlight = null;
  affiliateCacheGeneration++;
}

export async function fetchAffiliateRequests(
  forceRefresh = false
): Promise<AffiliateRequestsResponse> {
  if (!forceRefresh && affiliateCache && Date.now() - affiliateCache.timestamp < AFFILIATE_CACHE_TTL_MS) {
    return affiliateCache.data;
  }

  if (!forceRefresh && affiliateInFlight) {
    return affiliateInFlight;
  }

  const generation = affiliateCacheGeneration;
  const promise = (async () => {
    const res = await fetch("/api/admin/affiliate-requests", {
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(json.error || "Failed to load affiliate requests");
    }
    const data: AffiliateRequestsResponse = {
      requests: json.requests || [],
      counts: json.counts || { pending: 0, approved: 0, rejected: 0, total: 0 },
    };
    if (generation === affiliateCacheGeneration) {
      affiliateCache = { data, timestamp: Date.now() };
    }
    return data;
  })().finally(() => {
    if (affiliateInFlight === promise) {
      affiliateInFlight = null;
    }
  });

  affiliateInFlight = promise;
  return promise;
}

export async function fetchAffiliateCounts(): Promise<AffiliateCounts> {
  if (affiliateCache && Date.now() - affiliateCache.timestamp < AFFILIATE_CACHE_TTL_MS) {
    return affiliateCache.data.counts;
  }

  if (affiliateInFlight) {
    const full = await affiliateInFlight;
    return full.counts;
  }

  if (affiliateCountsInFlight) {
    return affiliateCountsInFlight;
  }

  const promise = (async () => {
    const res = await fetch("/api/admin/affiliate-requests?countsOnly=1", {
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(json.error || "Failed to load affiliate request counts");
    }
    return (json.counts || { pending: 0, approved: 0, rejected: 0, total: 0 }) as AffiliateCounts;
  })().finally(() => {
    if (affiliateCountsInFlight === promise) {
      affiliateCountsInFlight = null;
    }
  });

  affiliateCountsInFlight = promise;
  return promise;
}

export async function decideAffiliateRequest(
  requestId: string,
  action: "approve" | "reject",
  rejectionReason?: string
): Promise<{ message?: string }> {
  const res = await fetch(`/api/admin/affiliate-requests/${encodeURIComponent(requestId)}/decision`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action,
      rejectionReason: action === "reject" ? rejectionReason : undefined,
    }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json.error || "Failed to process affiliate decision");
  }
  invalidateAffiliateRequestsCache();
  return json;
}

/** Last loaded affiliate requests (even if older than the TTL), so a view can paint at once and refresh after. */
export function peekAffiliateRequestsCache(): AffiliateRequestsResponse | null {
  return affiliateCache?.data ?? null;
}
