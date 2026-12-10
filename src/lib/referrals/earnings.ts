import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "@/lib/supabase/fetch-all-rows";

/**
 * Referral earnings are split down the referral chain by the database
 * (trigger `split_referral_earnings`, see migration 20261210): 50% to the
 * direct referrer, 40% to the person above, 10% to the next one up.
 * Each person's earnings are rows in `referral_earnings`.
 *
 * Every helper returns null when the table is missing (migration not applied
 * yet), so callers can fall back to the old per-referral totals.
 */

export interface EarningRow {
  referral_id: string;
  buyer_id: string;
  via_user_id: string | null;
  level: number;
  share_percent: number;
  amount: number;
  created_at: string;
}

/** Total earned per person, for the given people (or everyone when ids is omitted). */
export async function sumEarningsByBeneficiary(
  admin: SupabaseClient,
  ids?: string[]
): Promise<Map<string, number> | null> {
  if (ids && ids.length === 0) return new Map();
  const { data, error } = await fetchAllRows((from, to) => {
    const base = admin.from("referral_earnings").select("id, beneficiary_id, amount");
    return (ids ? base.in("beneficiary_id", ids) : base).order("id", { ascending: true }).range(from, to);
  });
  if (error) return null;
  const totals = new Map<string, number>();
  for (const row of (data || []) as any[]) {
    totals.set(row.beneficiary_id, (totals.get(row.beneficiary_id) || 0) + (Number(row.amount) || 0));
  }
  return totals;
}

/** Every earning of one person. */
export async function fetchEarningsFor(admin: SupabaseClient, userId: string): Promise<EarningRow[] | null> {
  const { data, error } = await fetchAllRows((from, to) =>
    admin
      .from("referral_earnings")
      .select("id, referral_id, buyer_id, via_user_id, level, share_percent, amount, created_at")
      .eq("beneficiary_id", userId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(from, to)
  );
  if (error) return null;
  return ((data || []) as any[]).map((r) => ({
    referral_id: r.referral_id,
    buyer_id: r.buyer_id,
    via_user_id: r.via_user_id,
    level: Number(r.level) || 1,
    share_percent: Number(r.share_percent) || 0,
    amount: Number(r.amount) || 0,
    created_at: r.created_at,
  }));
}

/**
 * The percentage this person gets when someone they referred buys or renews
 * (100 when nobody above them earns, otherwise 50). Used to show expected
 * earnings on referrals that have not converted yet.
 */
export async function directReferrerSharePercent(admin: SupabaseClient, userId: string): Promise<number> {
  const { data, error } = await admin.rpc("referral_chain", { p_referrer: userId, p_buyer: null });
  if (error || !Array.isArray(data)) return 100;
  const first = (data as any[]).find((r) => Number(r.level) === 1 && r.beneficiary_id === userId);
  return first ? Number(first.share_percent) || 100 : 100;
}
