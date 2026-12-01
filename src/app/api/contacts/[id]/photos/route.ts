import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { randomUUID } from "crypto";
import { createAdminClient } from "@/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BUCKET = "business-cards";
const MAX_BYTES = 500 * 1024; // the bucket's limit (512000); the app shrinks photos to ~150 KB first
// The bucket only accepts these two (migration 20261026).
const TYPES: Record<string, { ext: "webp" | "jpg"; mime: string }> = {
  "image/webp": { ext: "webp", mime: "image/webp" },
  "image/jpeg": { ext: "jpg", mime: "image/jpeg" },
  "image/jpg": { ext: "jpg", mime: "image/jpeg" },
};

/**
 * Add or replace the front/back photo of a contact's business card.
 * The app compresses the photo to WebP in the browser before sending it.
 * Allowed for the business owner and the team member whose card it was.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> | { id: string } }) {
  const { id: contactId } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(contactId)) {
    return NextResponse.json({ error: "Invalid contact ID" }, { status: 400 });
  }

  const cookieStore = cookies();
  const supabase = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      get(name: string) {
        return cookieStore.get(name)?.value;
      },
    },
  });
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });

  let admin;
  try {
    admin = createAdminClient();
  } catch {
    return NextResponse.json({ error: "Server storage not configured" }, { status: 500 });
  }

  const { data: contact, error: fetchErr } = await admin
    .from("contacts")
    .select("id, owner_id, employee_id, card_front_path, card_back_path")
    .eq("id", contactId)
    .maybeSingle();
  if (fetchErr || !contact) return NextResponse.json({ error: "Contact not found" }, { status: 404 });

  if (contact.owner_id !== user.id) {
    // A team member may only change contacts that came in through their own card.
    const { data: emp } = await admin
      .from("employees")
      .select("id")
      .eq("owner_id", contact.owner_id)
      .eq("user_id", user.id)
      .eq("login_enabled", true)
      .maybeSingle();
    if (!emp || contact.employee_id !== emp.id) {
      return NextResponse.json({ error: "You can't change this contact." }, { status: 403 });
    }
  }

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json({ error: "The photo didn't arrive. Please try again." }, { status: 400 });
  }
  const files = { front: formData.get("front"), back: formData.get("back") };
  const sides = (["front", "back"] as const).filter((s) => files[s] instanceof Blob && (files[s] as Blob).size > 0);
  if (!sides.length) return NextResponse.json({ error: "Please choose a photo to upload." }, { status: 400 });

  for (const s of sides) {
    const f = files[s] as Blob;
    if (!TYPES[f.type]) return NextResponse.json({ error: "Please use a JPG or WebP photo." }, { status: 400 });
    if (f.size > MAX_BYTES) {
      return NextResponse.json({ error: "That photo is too large. Please try again (it is shrunk automatically)." }, { status: 413 });
    }
  }

  const folder = `${contact.owner_id}/${contact.employee_id || "owner"}`;
  const paths = { front: contact.card_front_path as string | null, back: contact.card_back_path as string | null };
  const replaced: string[] = [];

  for (const s of sides) {
    const f = files[s] as Blob;
    const path = `${folder}/${randomUUID()}-${s}.${TYPES[f.type].ext}`;
    const { error: uploadErr } = await admin.storage
      .from(BUCKET)
      .upload(path, Buffer.from(await f.arrayBuffer()), { contentType: TYPES[f.type].mime, upsert: false, cacheControl: "3600" });
    if (uploadErr) {
      console.error(`[Contact Photo Upload] ${s} error:`, uploadErr);
      return NextResponse.json({ error: `Couldn't upload the ${s} photo. Please try again.` }, { status: 500 });
    }
    if (paths[s] && paths[s] !== path) replaced.push(paths[s]!);
    paths[s] = path;
  }

  const { error: rpcErr } = await admin.rpc("update_contact_card_photo", {
    p_contact_id: contactId,
    p_front_path: paths.front,
    p_back_path: paths.back,
  });
  if (rpcErr) {
    console.error("[Contact Photo Upload] RPC update error:", rpcErr);
    // Don't leave the new files behind.
    const fresh = sides.map((s) => paths[s]).filter((p): p is string => !!p);
    await admin.storage.from(BUCKET).remove(fresh).catch(() => {});
    return NextResponse.json({ error: "Couldn't save the photo to this contact." }, { status: 500 });
  }

  // The old photo is no longer used.
  if (replaced.length) await admin.storage.from(BUCKET).remove(replaced).catch(() => {});

  return NextResponse.json({ success: true, card_front_path: paths.front, card_back_path: paths.back });
}
