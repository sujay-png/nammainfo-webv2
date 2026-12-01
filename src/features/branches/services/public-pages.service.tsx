import { cache } from "react";
import { createCachedPublicClient } from "@/supabase/server";
import { createAdminClient } from "@/supabase/admin";
import GatedProfileView from "@/components/GatedProfileView";
import { getMembership } from "@/lib/membership";
import type { Card, Employee, Profile, Review } from "@/supabase/database-types";
import type { Branch } from "../types";

/**
 * Shared data loading for the public card routes:
 *   /[slug]                      main profile
 *   /[slug]/[employee]           branch, or team member (legacy link)
 *   /[slug]/[employee]/[member]  team member of a branch
 *
 * Each loader is wrapped in React `cache()`, so generateMetadata and the
 * page share one set of queries per request. All of them tolerate the
 * branches migration not being run yet (they just find no branches).
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PUBLIC_PROFILE_BASE_COLUMNS =
  "id, username, slug, owner_name, business_name, job_title, business_type, bio, phone, email, website, address, city, pincode, gst_number, google_place_id, maps_url, years_in_business, clients_served, coverage_area, avatar_url, logo_url, cover_url, brochure_url, theme, services, products, gallery, social_links, bank_accounts, testimonials, clients, subscription_plan, is_member, membership_expires_at, status";
const PUBLIC_PROFILE_COLUMNS = `${PUBLIC_PROFILE_BASE_COLUMNS}, custom_links, custom_buttons`;
const PUBLIC_CARD_COLUMNS = "id, profile_id, public_slug, is_active";
const PUBLIC_EMPLOYEE_COLUMNS =
  "id, owner_id, name, designation, email, phone, slug, avatar_url, cover_url, branch_id, is_active, user_id";
const PUBLIC_REVIEW_COLUMNS = "id, reviewer_name, rating, comment, created_at";
const PUBLIC_BRANCH_COLUMNS =
  "id, owner_id, slug, name, contact_person, contact_title, phone, whatsapp, email, address, city, pincode, maps_url, google_place_id, cover_url, logo_url, services, products, is_active, sort_order";

async function selectProfileSingle(
  supabase: ReturnType<typeof createCachedPublicClient>,
  column: "username" | "id",
  value: string
): Promise<Profile | null> {
  const res = await supabase
    .from("profiles")
    .select(PUBLIC_PROFILE_COLUMNS)
    .eq(column, value)
    .maybeSingle();
  if (!res.error) return res.data as unknown as Profile | null;
  // Older DB environments without custom_links/custom_buttons columns fall back cleanly without exposing private columns.
  const fallback = await supabase
    .from("profiles")
    .select(PUBLIC_PROFILE_BASE_COLUMNS)
    .eq(column, value)
    .maybeSingle();
  return fallback.data as unknown as Profile | null;
}

/** /<slug> → profile (+ card when found by card link). Username first, then card public_slug / id. */
export const resolveOwner = cache(async (rawSlug: string) => {
  let slug = rawSlug;
  try {
    const decoded = decodeURIComponent(rawSlug);
    slug = decoded.replace(/^(\{+[\d\w_]+\}+|%7b+[\d\w_]+%7d+)/i, "").trim();
  } catch {
    slug = rawSlug.replace(/^(\{+[\d\w_]+\}+|%7b+[\d\w_]+%7d+)/i, "").trim();
  }
  const supabase = createCachedPublicClient();

  const byUsername = await selectProfileSingle(supabase, "username", slug);
  if (byUsername) return { profile: byUsername, card: null as Card | null };

  const { data: cardData } = await supabase
    .from("cards")
    .select(PUBLIC_CARD_COLUMNS)
    .eq(UUID_RE.test(slug) ? "id" : "public_slug", slug)
    .maybeSingle();
  const card = cardData as unknown as Card | null;
  if (!card || !card.is_active) return null;

  const profileData = await selectProfileSingle(supabase, "id", card.profile_id);
  if (!profileData) return null;
  return { profile: profileData, card };
});

/** Active branches of a business, in the owner's order. */
export const getBranches = cache(async (ownerId: string): Promise<Branch[]> => {
  const { data, error } = await createCachedPublicClient()
    .from("branches")
    .select(PUBLIC_BRANCH_COLUMNS)
    .eq("owner_id", ownerId)
    .eq("is_active", true)
    .order("sort_order")
    .order("created_at");
  if (error) return []; // table not created yet
  return (data ?? []) as unknown as Branch[];
});

export const findBranch = cache(async (ownerId: string, slug: string): Promise<Branch | null> => {
  const s = slug.toLowerCase();
  return (await getBranches(ownerId)).find((b) => b.slug === s) ?? null;
});

/** An active team member by link. If old data has two with the same link, the first one wins. */
export const findEmployee = cache(async (ownerId: string, slug: string): Promise<Employee | null> => {
  const { data } = await createCachedPublicClient()
    .from("employees")
    .select(PUBLIC_EMPLOYEE_COLUMNS)
    .eq("owner_id", ownerId)
    .eq("slug", slug)
    .eq("is_active", true)
    .order("created_at")
    .limit(1);
  return ((data ?? [])[0] as unknown as Employee) ?? null;
});

/** Card, latest reviews and team for a business page. */
export const loadPageData = cache(async (ownerId: string, knownCard: Card | null) => {
  const supabase = createCachedPublicClient();
  const [{ data: cardData }, { data: reviewsData }, { data: employeesData }] = await Promise.all([
    knownCard
      ? Promise.resolve({ data: knownCard })
      : supabase.from("cards").select(PUBLIC_CARD_COLUMNS).eq("profile_id", ownerId).eq("is_active", true).maybeSingle(),
    supabase
      .from("reviews")
      .select(PUBLIC_REVIEW_COLUMNS)
      .eq("profile_id", ownerId)
      .order("created_at", { ascending: false })
      .limit(10),
    supabase
      .from("employees")
      .select(PUBLIC_EMPLOYEE_COLUMNS)
      .eq("owner_id", ownerId)
      .eq("is_active", true)
      .order("created_at"),
  ]);
  return {
    card: cardData as Card | null,
    reviews: (reviewsData as unknown as Review[]) ?? [],
    employees: (employeesData as unknown as Employee[]) ?? [],
  };
});

/**
 * Suspended, free (never paid) or expired accounts get a holding page
 * instead of the profile, on every route: main, branch and team member.
 * Returns the holding page, or null when the page may show.
 */
export function membershipGate(profile: Profile) {
  const m = getMembership(profile);
  if (m.isSuspended) return <GatedProfileView profile={profile} reason="suspended" />;
  if (m.isFree) return <GatedProfileView profile={profile} reason="free" />;
  if (m.isExpired) return <GatedProfileView profile={profile} reason="expired" />;
  return null;
}

/** The link name a business is reached by: its username, else the slug it was opened with. */
export function publicHandle(profile: Profile, openedWith: string) {
  return profile.username || openedWith;
}

/** Check whether an employee with a login account is an active Partner. */
export const resolveEmployeePartnerStatus = cache(async (userId?: string | null): Promise<boolean> => {
  if (!userId) return false;
  try {
    const admin = createAdminClient();
    const { data } = await admin
      .from("profiles")
      .select("is_partner, is_campaign_manager, role")
      .eq("id", userId)
      .maybeSingle();
    if (!data) return false;
    return Boolean(
      (data as any).is_partner ||
        data.is_campaign_manager ||
        data.role === "partner" ||
        data.role === "campaign_manager"
    );
  } catch {
    return false;
  }
});
