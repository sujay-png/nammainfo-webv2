import { NextResponse } from "next/server";
import { createClient } from "@/supabase/server";
import { createAdminClient } from "@/supabase/admin";
import { endpointSchema, subscriptionSchema } from "@/lib/push/subscription";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Enough for several phones and computers; the oldest is dropped after that. */
const MAX_DEVICES = 10;

async function signedInUserId(): Promise<string | null> {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  return data?.claims?.sub ?? null;
}

/** Turn alerts on for this browser, for whoever is signed in. */
export async function POST(request: Request) {
  const userId = await signedInUserId();
  if (!userId) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });

  const parsed = subscriptionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid subscription" }, { status: 400 });

  const admin = createAdminClient();
  const { endpoint, keys } = parsed.data;
  const { error } = await admin
    .from("push_subscriptions")
    .upsert(
      { user_id: userId, endpoint, p256dh: keys.p256dh, auth: keys.auth, created_at: new Date().toISOString() },
      { onConflict: "endpoint" }
    );
  if (error) {
    console.error("[push] saving subscription failed:", error.message);
    return NextResponse.json({ error: "Could not turn on notifications" }, { status: 500 });
  }

  const { data: older } = await admin
    .from("push_subscriptions")
    .select("id")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .range(MAX_DEVICES, MAX_DEVICES + 50);
  if (older?.length) {
    await admin.from("push_subscriptions").delete().in("id", older.map((d) => d.id));
  }
  return NextResponse.json({ success: true });
}

/** Turn alerts off for this browser. */
export async function DELETE(request: Request) {
  const userId = await signedInUserId();
  if (!userId) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });

  const body = await request.json().catch(() => null);
  const endpoint = endpointSchema.safeParse(body?.endpoint);
  if (!endpoint.success) return NextResponse.json({ error: "Invalid subscription" }, { status: 400 });

  const { error } = await createAdminClient()
    .from("push_subscriptions")
    .delete()
    .eq("user_id", userId)
    .eq("endpoint", endpoint.data);
  if (error) {
    console.error("[push] removing subscription failed:", error.message);
    return NextResponse.json({ error: "Could not turn off notifications" }, { status: 500 });
  }
  return NextResponse.json({ success: true });
}
