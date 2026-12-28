import { NextResponse } from "next/server";
import { waitUntil } from "@vercel/functions";
import { createClient } from "@/supabase/server";
import { createAdminClient } from "@/supabase/admin";
import { cardTapSchema, notifyCardTap } from "@/lib/push/card-tap";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Called when a public card is opened. Open to visitors who aren't signed in,
 * so it reveals nothing (always 204) and alerts are limited per owner.
 */
export async function POST(request: Request) {
  const done = new NextResponse(null, { status: 204 });
  const parsed = cardTapSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return done;

  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  waitUntil(
    notifyCardTap(createAdminClient(), parsed.data, data?.claims?.sub ?? null).catch((err) =>
      console.warn("[push] tap alert failed:", err)
    )
  );
  return done;
}
