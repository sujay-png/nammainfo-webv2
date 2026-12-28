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
 * team member with a login is told about their own card too. Visitors stay
 * anonymous, and people aren't told about their own visits. Returns how many
 * people were told.
 */
export async function notifyCardTap(
  admin: SupabaseClient,
  tap: z.infer<typeof cardTapSchema>,
  viewerId: string | null
): Promise<number> {
  if (viewerId === tap.profileId) return 0; // the owner looking at their own business

  const own = { title: "Someone opened your card", body: "Your digital card was just viewed." };
  if (!tap.employeeId) {
    return Number(await tell(admin, tap.profileId, own));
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

  const told = await Promise.all([
    tell(admin, tap.profileId, {
      title: `Someone opened ${employee.name}'s card`,
      body: "Your team member's digital card was just viewed.",
    }),
    employee.user_id && employee.login_enabled ? tell(admin, employee.user_id, own) : false,
  ]);
  return told.filter(Boolean).length;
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
