import type { SupabaseClient } from "@supabase/supabase-js";
import { sendNotification } from "web-push";

/**
 * Sends notifications to the phones and computers a user allowed. SERVER ONLY.
 * Never throws: an alert must not break the payment or job that triggered it.
 */

export interface PushMessage {
  title: string;
  body: string;
  /** Page to open when tapped, on the site the alert was allowed on. */
  url: string;
  /** A newer alert with the same tag replaces the older one. */
  tag?: string;
}

const DAY_SECONDS = 24 * 60 * 60;

function vapidDetails() {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) return null;
  return { subject: "mailto:support@nammainfo.in", publicKey, privateKey };
}

/** Returns how many devices accepted the alert. */
export async function sendPush(
  admin: SupabaseClient,
  userIds: string[],
  message: PushMessage
): Promise<number> {
  const vapid = vapidDetails();
  if (!vapid || userIds.length === 0) return 0;

  try {
    const { data, error } = await admin
      .from("push_subscriptions")
      .select("id, endpoint, p256dh, auth")
      .in("user_id", userIds);
    if (error) throw error;

    const expired: string[] = [];
    const results = await Promise.all(
      (data ?? []).map(async (device) => {
        try {
          await sendNotification(
            { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
            JSON.stringify(message),
            { vapidDetails: vapid, TTL: DAY_SECONDS, urgency: "high", timeout: 10_000 }
          );
          return true;
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          // The app was removed or alerts were turned off in the browser.
          if (status === 404 || status === 410) expired.push(device.id);
          else console.warn("[push] send failed:", status ?? (err as Error).message);
          return false;
        }
      })
    );

    if (expired.length > 0) {
      await admin.from("push_subscriptions").delete().in("id", expired);
    }
    return results.filter(Boolean).length;
  } catch (err) {
    console.warn("[push] skipped:", (err as Error).message);
    return 0;
  }
}

/** Alerts every platform admin. */
export async function sendPushToAdmins(admin: SupabaseClient, message: PushMessage): Promise<number> {
  const { data, error } = await admin.from("profiles").select("id").or("is_admin.eq.true,role.eq.admin");
  if (error) {
    console.warn("[push] could not list admins:", error.message);
    return 0;
  }
  return sendPush(admin, (data ?? []).map((p) => p.id as string), message);
}
