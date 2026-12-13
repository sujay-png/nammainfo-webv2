import { createClient } from "@/supabase/client";
import { getCurrentUser } from "@/supabase/current-user";

/**
 * Saved Cards — client helpers.
 *
 * Speed tricks:
 *  - Saving is optimistic: the UI says "Saved" immediately and the
 *    database call happens in the background.
 *  - The Saved page reads a local cache first (instant), then refreshes
 *    from the database. A card saved on a profile page is added to that
 *    cache straight away, so it's already there when you open Saved.
 *  - If you tap "Save" while signed out, the card is remembered locally
 *    and saved automatically the moment you sign in or sign up.
 */

export interface SavedCardSummary {
  /** The business (profiles.id). */
  id: string;
  /** Set when this is a team member's card (not the business's main card). */
  employee_id?: string | null;
  /** Where the card opens, e.g. /akshara or /akshara/ravi. */
  href?: string | null;
  owner_name: string | null;
  business_name: string | null;
  job_title: string | null;
  logo_url: string | null;
  avatar_url?: string | null;
  username: string | null;
  slug: string | null;
  category?: string | null;
  saved_at: string;
}

const PENDING_KEY = "nammainfo:pendingSaves";

/** One saved card = a business's main card, or one team member's card. */
export function savedKey(c: { id: string; employee_id?: string | null }) {
  return c.employee_id ? `${c.id}:${c.employee_id}` : c.id;
}
/** "ownerId" or "ownerId:employeeId" (used in the sign-up link and the pending queue). */
function parseKey(key: string): { ownerId: string; employeeId: string | null } {
  const [ownerId, employeeId] = key.split(":");
  return { ownerId, employeeId: employeeId || null };
}
const cacheKey = (userId: string) => `nammainfo:saved:${userId}`;

/* ---------- local cache ---------- */

export function readSavedCache(userId: string): SavedCardSummary[] | null {
  try {
    const raw = localStorage.getItem(cacheKey(userId));
    return raw ? (JSON.parse(raw) as SavedCardSummary[]) : null;
  } catch {
    return null;
  }
}

export function writeSavedCache(userId: string, cards: SavedCardSummary[]) {
  try {
    localStorage.setItem(cacheKey(userId), JSON.stringify(cards.slice(0, 500)));
  } catch {}
}

function upsertCache(userId: string, card: SavedCardSummary) {
  const key = savedKey(card);
  const list = (readSavedCache(userId) ?? []).filter((c) => savedKey(c) !== key);
  writeSavedCache(userId, [card, ...list]);
}

function removeFromCache(userId: string, key: string) {
  const list = readSavedCache(userId);
  if (list) writeSavedCache(userId, list.filter((c) => savedKey(c) !== key));
}

/* ---------- pending saves (signed-out taps) ---------- */

function readPending(): string[] {
  try {
    return JSON.parse(localStorage.getItem(PENDING_KEY) || "[]") as string[];
  } catch {
    return [];
  }
}

/** key = savedKey(card): "ownerId" or "ownerId:employeeId". */
export function queuePendingSave(key: string) {
  try {
    const list = readPending().filter((id) => id !== key);
    localStorage.setItem(PENDING_KEY, JSON.stringify([...list, key].slice(-50)));
  } catch {}
}

/**
 * Saves any cards tapped while signed out. Two sources:
 *  - this browser's local queue (signed in on the same phone), and
 *  - `pending_save` on the account itself, set at sign-up — so it still
 *    works if the confirmation email is opened in another browser/app.
 * Concurrent callers share one run, so a page that awaits this always
 * sees the save finished before it loads the list.
 */
let inflight: Promise<void> | null = null;

export function flushPendingSaves(): Promise<void> {
  if (!inflight) {
    inflight = doFlush().finally(() => {
      inflight = null;
    });
  }
  return inflight;
}

async function doFlush() {
  const user = await getCurrentUser();
  if (!user) return;

  const fromAccount = (user.user_metadata as { pending_save?: string | null } | undefined)?.pending_save;
  const keys = new Set(readPending());
  if (fromAccount) keys.add(fromAccount);
  const todo = Array.from(keys)
    .map(parseKey)
    .filter((k) => k.ownerId && k.ownerId !== user.id);
  if (todo.length === 0) {
    try {
      localStorage.removeItem(PENDING_KEY);
    } catch {}
    return;
  }

  const supabase = createClient();
  const results = await Promise.all(todo.map((k) => rpcSave(supabase, k.ownerId, k.employeeId)));
  if (results.some((r) => r.error)) return; // keep the queue; retry next time

  try {
    localStorage.removeItem(PENDING_KEY);
  } catch {}
  if (fromAccount) {
    await supabase.auth.updateUser({ data: { pending_save: null } }).catch(() => {});
  }
}

/* ---------- save / unsave ---------- */

/** Only send p_employee_id for a team member's card, so a database that
 *  hasn't run 20261213 yet still saves main cards. */
function rpcSave(supabase: ReturnType<typeof createClient>, ownerId: string, employeeId: string | null) {
  return supabase.rpc(
    "save_card",
    (employeeId ? { p_owner_id: ownerId, p_employee_id: employeeId } : { p_owner_id: ownerId }) as never
  );
}

export async function saveCard(userId: string, card: SavedCardSummary) {
  upsertCache(userId, card); // instant
  const supabase = createClient();
  const { data, error } = await rpcSave(supabase, card.id, card.employee_id ?? null);
  // false = not saved (e.g. your own business's card)
  if (error || data === false) {
    removeFromCache(userId, savedKey(card));
    throw error ?? new Error("not saved");
  }
}

export async function unsaveCard(userId: string, ownerId: string, employeeId: string | null = null) {
  removeFromCache(userId, savedKey({ id: ownerId, employee_id: employeeId })); // instant
  const supabase = createClient();
  await supabase.rpc(
    "unsave_card",
    (employeeId ? { p_owner_id: ownerId, p_employee_id: employeeId } : { p_owner_id: ownerId }) as never
  );
}
