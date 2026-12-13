import type { createClient } from "@/supabase/client";
import { employeePath } from "@/features/branches/lib/paths";
import { savedKey, type SavedCardSummary } from "@/features/saved-cards/services/saved-cards.service";

type Supabase = ReturnType<typeof createClient>;
export type SavedCardInfo = Omit<SavedCardSummary, "saved_at">;

const PROFILE_FIELDS = "id, owner_name, business_name, job_title, logo_url, avatar_url, username, slug";

/**
 * Turns saved-card rows (business id + optional team member id) into what the
 * lists show: name, title, photo and the link to open.
 *  - Main card: the business owner's name, title and logo, link /<username>.
 *  - Team member's card: their name, designation and photo, under the
 *    business name, link /<username>/<member> (or /<username>/<branch>/<member>).
 * Returns a map keyed by savedKey(); rows whose card no longer exists are left out.
 */
export async function resolveSavedCards(
  supabase: Supabase,
  rows: { connected_user_id: string; employee_id?: string | null }[]
): Promise<Map<string, SavedCardInfo>> {
  const out = new Map<string, SavedCardInfo>();
  const ownerIds = Array.from(new Set(rows.map((r) => r.connected_user_id)));
  if (!ownerIds.length) return out;
  const empIds = Array.from(new Set(rows.map((r) => r.employee_id).filter((x): x is string => !!x)));

  const [{ data: profs }, empRes] = await Promise.all([
    supabase.from("profiles").select(PROFILE_FIELDS).in("id", ownerIds),
    empIds.length
      ? supabase.from("employees").select("id, owner_id, name, designation, avatar_url, slug, branch_id").in("id", empIds)
      : Promise.resolve({ data: [] as unknown[] }),
  ]);
  const byOwner = new Map(((profs ?? []) as SavedCardInfo[]).map((p) => [p.id, p]));
  const emps = (empRes.data ?? []) as {
    id: string; owner_id: string; name: string; designation: string | null;
    avatar_url: string | null; slug: string; branch_id: string | null;
  }[];

  const branchIds = Array.from(new Set(emps.map((e) => e.branch_id).filter((x): x is string => !!x)));
  const branchSlug = new Map<string, string>();
  if (branchIds.length) {
    // Only active branches are readable publicly; a hidden branch falls back to the main-office link.
    const { data: brs } = await supabase.from("branches").select("id, slug, is_active").in("id", branchIds);
    for (const b of (brs ?? []) as { id: string; slug: string; is_active: boolean }[]) if (b.is_active) branchSlug.set(b.id, b.slug);
  }
  const byEmp = new Map(emps.map((e) => [e.id, e]));

  for (const r of rows) {
    const biz = byOwner.get(r.connected_user_id);
    if (!biz) continue;
    const handle = biz.username || biz.slug;
    if (!r.employee_id) {
      out.set(savedKey({ id: biz.id }), { ...biz, employee_id: null, href: handle ? `/${handle}` : null });
      continue;
    }
    const e = byEmp.get(r.employee_id);
    if (!e) continue;
    out.set(savedKey({ id: biz.id, employee_id: e.id }), {
      id: biz.id,
      employee_id: e.id,
      owner_name: e.name,
      job_title: e.designation,
      business_name: biz.business_name || biz.owner_name,
      avatar_url: e.avatar_url,
      logo_url: e.avatar_url ? null : biz.logo_url, // their photo, else the business logo
      username: biz.username,
      slug: biz.slug,
      href: handle ? employeePath(handle, e.slug, e.branch_id ? branchSlug.get(e.branch_id) : null) : null,
    });
  }
  return out;
}

/** Saved-card rows for a user; falls back gracefully before migration 20261213 (no employee_id column). */
export async function selectMySavedRows(supabase: Supabase, userId: string) {
  const withEmp = await supabase
    .from("connections")
    .select("id, connected_user_id, employee_id, created_at, category")
    .eq("user_id", userId)
    .order("created_at", { ascending: false });
  if (!withEmp.error) return (withEmp.data ?? []) as SavedRow[];
  const plain = await supabase
    .from("connections")
    .select("id, connected_user_id, created_at, category")
    .eq("user_id", userId)
    .order("created_at", { ascending: false });
  return ((plain.data ?? []) as SavedRow[]).map((r) => ({ ...r, employee_id: null }));
}

export interface SavedRow {
  id: string;
  connected_user_id: string;
  employee_id: string | null;
  created_at: string;
  category?: string | null;
}
