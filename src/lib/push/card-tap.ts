import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { sendPush } from "@/lib/push/send";

export const cardTapSchema = z.object({
  profileId: z.string().uuid(),
  /** Set when a team member's card was opened, not the owner's own. */
  employeeId: z.string().uuid().nullish(),
});

/**
 * Tells a business owner that their card, or a team member's, was opened.
 * Saved to the in-app list and pushed to their devices. Visitors stay
 * anonymous. Returns whether the owner was told.
 */
export async function notifyCardTap(
  admin: SupabaseClient,
  tap: z.infer<typeof cardTapSchema>,
  viewerId: string | null
): Promise<boolean> {
  if (viewerId === tap.profileId) return false; // the owner looking at their own card

  let title = "Someone opened your card";
  let body = "Your digital card was just viewed.";
  if (tap.employeeId) {
    const { data: employee } = await admin
      .from("employees")
      .select("name, user_id")
      .eq("id", tap.employeeId)
      .eq("owner_id", tap.profileId)
      .eq("is_active", true)
      .maybeSingle();
    if (!employee) return false;
    if (viewerId && employee.user_id === viewerId) return false; // their own card
    title = `Someone opened ${employee.name}'s card`;
    body = "Your team member's digital card was just viewed.";
  }

  const { data: allowed, error } = await admin.rpc("claim_tap_alert", { p_user_id: tap.profileId });
  if (error) console.warn("[push] tap limit check failed:", error.message);
  if (!allowed) return false;

  const { error: saveError } = await admin
    .from("user_notifications")
    .insert({ user_id: tap.profileId, kind: "card_tap", title, body, url: "/dashboard/home", pushed: true });
  if (saveError) console.warn("[push] could not save tap alert:", saveError.message);

  await sendPush(admin, [tap.profileId], { title, body, url: "/dashboard/home", tag: "card-tap" });
  return true;
}
