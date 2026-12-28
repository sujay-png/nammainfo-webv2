import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { sendPush } from "@/lib/push/send";

export const cardTapSchema = z.object({
  profileId: z.string().uuid(),
  /** Set when a team member's card was opened, not the owner's own. */
  employeeId: z.string().uuid().nullish(),
});

/**
 * Tells a business owner that their card, or a team member's, was opened. A
 * team member with a login is told about their own card too. Signed-in visitors
 * are named; the rest are "Someone". People aren't told about their own visits.
 * Returns how many people were told.
 */
export async function notifyCardTap(
  admin: SupabaseClient,
  tap: z.infer<typeof cardTapSchema>,
  viewerId: string | null
): Promise<number> {
  if (viewerId === tap.profileId) return 0; // the owner looking at their own business

  if (!tap.employeeId) {
    return Number(await tell(admin, tap.profileId, ownCard(await visitor(admin, viewerId))));
  }

  const { data: employee } = await admin
    .from("employees")
    .select("name, user_id, login_enabled")
    .eq("id", tap.employeeId)
    .eq("owner_id", tap.profileId)
    .eq("is_active", true)
    .maybeSingle();
  if (!employee) return 0;
  if (viewerId && employee.user_id === viewerId) return 0; // their own card

  const who = await visitor(admin, viewerId);
  const told = await Promise.all([
    tell(admin, tap.profileId, {
      title: `${who.name} viewed ${employee.name}'s profile`,
      body: who.company ? `From ${who.company}.` : "They opened your team member's Namma Info card.",
    }),
    employee.user_id && employee.login_enabled ? tell(admin, employee.user_id, ownCard(who)) : false,
  ]);
  return told.filter(Boolean).length;
}

interface Visitor {
  name: string;
  company: string | null;
}

function ownCard(who: Visitor) {
  return {
    title: `${who.name} viewed your profile`,
    body: who.company ? `From ${who.company}.` : "They opened your Namma Info card.",
  };
}

const clean = (text: string | null | undefined) => text?.replace(/\s+/g, " ").trim().slice(0, 60) || null;

/** Who opened the card, as they named themselves on Namma Info. */
async function visitor(admin: SupabaseClient, viewerId: string | null): Promise<Visitor> {
  const unknown = { name: "Someone", company: null };
  if (!viewerId) return unknown;

  // Team members first: their login also has a profile, but without their details.
  const { data: member } = await admin
    .from("employees")
    .select("name, owner_id")
    .eq("user_id", viewerId)
    .eq("is_active", true)
    .limit(1)
    .maybeSingle();
  const { data: profile } = await admin
    .from("profiles")
    .select("owner_name, business_name, is_admin, role")
    .eq("id", member?.owner_id ?? viewerId)
    .maybeSingle();
  // Namma Info's own staff check cards as part of their work.
  if (!member && (profile?.is_admin || ["admin", "designer"].includes(profile?.role))) return unknown;

  const company = clean(profile?.business_name);
  const name = clean(member ? member.name : profile?.owner_name);
  if (!name) return company ? { name: company, company: null } : unknown;
  return { name, company: company === name ? null : company };
}

/** Saves the alert to the person's in-app list and pushes it, within their limit. */
async function tell(
  admin: SupabaseClient,
  userId: string,
  text: { title: string; body: string }
): Promise<boolean> {
  const { data: allowed, error } = await admin.rpc("claim_tap_alert", { p_user_id: userId });
  if (error) console.warn("[push] tap limit check failed:", error.message);
  if (!allowed) return false;

  const url = "/dashboard/home"; // the same address for owners and team members
  const { error: saveError } = await admin
    .from("user_notifications")
    .insert({ user_id: userId, kind: "card_tap", ...text, url, pushed: true });
  if (saveError) console.warn("[push] could not save tap alert:", saveError.message);

  await sendPush(admin, [userId], { ...text, url, tag: "card-tap" });
  return true;
}
