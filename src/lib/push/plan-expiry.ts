import type { SupabaseClient } from "@supabase/supabase-js";
import { getMembership } from "@/lib/membership";
import { sendPush, type PushMessage } from "@/lib/push/send";

const DAY = 86_400_000;
const PAGE = 500;

interface ExpiringProfile {
  id: string;
  subscription_plan: string | null;
  is_member: boolean | null;
  membership_expires_at: string | null;
  status: string | null;
}

/**
 * The alert a member should get today, or null. Three per plan: a week before,
 * the day before, and once it has ended. The key holds the end date, so a
 * renewed plan gets its own alerts.
 */
export function planExpiryAlert(
  profile: ExpiringProfile,
  now = Date.now()
): { key: string; message: PushMessage } | null {
  const plan = getMembership(profile, now);
  if (!plan.isPaid || plan.isLifetime || plan.isSuspended || !plan.expiresAt) return null;

  const name = plan.isTrial ? "free trial" : "membership";
  const endsOn = plan.expiresAt.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  });
  const keep = plan.isTrial ? "Upgrade to Pro" : "Renew";
  const alert = (stage: string, title: string, body: string) => ({
    key: `plan_${stage}_${plan.expiresAt!.toISOString()}`,
    message: { title, body, url: "/dashboard/settings", tag: "plan-expiry" },
  });

  if (plan.isExpired) {
    // Long-expired accounts are left alone.
    if (now - plan.expiresAt.getTime() > 2 * DAY) return null;
    return alert("ended", `Your ${name} has ended`, `${keep} to bring your digital card back online.`);
  }
  const days = plan.daysLeft ?? Infinity;
  if (days <= 1) {
    return alert("1", `Your ${name} ends within a day`, `${keep} now so your digital card stays online.`);
  }
  if (days <= 7) {
    return alert("7", `Your ${name} ends in ${days} days`, `It ends on ${endsOn}. ${keep} to keep your digital card online.`);
  }
  return null;
}

/** Daily job: tells members, in the app and by push, that their plan is ending. */
export async function sendPlanExpiryAlerts(
  admin: SupabaseClient,
  now = Date.now()
): Promise<{ checked: number; alerted: number }> {
  // Keep the in-app list short.
  await admin
    .from("user_notifications")
    .delete()
    .lt("created_at", new Date(now - 90 * DAY).toISOString());

  let checked = 0;
  let alerted = 0;

  for (let from = 0; ; from += PAGE) {
    const { data, error } = await admin
      .from("profiles")
      .select("id, subscription_plan, is_member, membership_expires_at, status")
      .gte("membership_expires_at", new Date(now - 2 * DAY).toISOString())
      .lte("membership_expires_at", new Date(now + 7 * DAY).toISOString())
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const profiles = (data ?? []) as ExpiringProfile[];
    checked += profiles.length;

    for (let i = 0; i < profiles.length; i += 10) {
      const sent = await Promise.all(profiles.slice(i, i + 10).map((p) => alertOnce(admin, p, now)));
      alerted += sent.filter(Boolean).length;
    }
    if (profiles.length < PAGE) return { checked, alerted };
  }
}

async function alertOnce(admin: SupabaseClient, profile: ExpiringProfile, now: number): Promise<boolean> {
  const alert = planExpiryAlert(profile, now);
  if (!alert) return false;
  const { title, body, url } = alert.message;

  // In-app list: created once per stage.
  const { error } = await admin
    .from("user_notifications")
    .upsert(
      { user_id: profile.id, kind: "plan", title, body, url, dedupe_key: alert.key },
      { onConflict: "user_id,dedupe_key", ignoreDuplicates: true }
    );
  if (error) {
    console.warn("[push] could not save plan alert:", error.message);
    return false;
  }

  // Reserve the push first, so two runs at the same time can't both send it.
  const { data: reserved } = await admin
    .from("user_notifications")
    .update({ pushed: true })
    .match({ user_id: profile.id, dedupe_key: alert.key, pushed: false })
    .select("id");
  const id = reserved?.[0]?.id;
  if (!id) return false;
  if ((await sendPush(admin, [profile.id], alert.message)) > 0) return true;

  // No device yet, or sending failed: let tomorrow's run try again.
  await admin.from("user_notifications").update({ pushed: false }).eq("id", id);
  return false;
}
