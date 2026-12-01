import { cache } from "react";
import { createCachedPublicClient } from "@/supabase/server";
import type { Card, Profile } from "@/supabase/database-types";

const CARD_COLUMNS = "id, profile_id, public_slug, is_active";
const CARD_PROFILE_COLUMNS =
  "id, username, slug, owner_name, business_name, job_title, bio, phone, email, website, avatar_url, logo_url";

/**
 * Resolves a card by its UUID or its friendly `public_slug`
 * (e.g. "wrnxt") — used by both the root vanity route (/[slug]) and the
 * legacy /c/[cardId] route so a card keeps working under either link.
 */
export async function getCardAndProfile(cardIdOrSlug: string) {
  return getCachedCardAndProfile(cardIdOrSlug);
}

const getCachedCardAndProfile = cache(async (cardIdOrSlug: string) => {
  const supabase = createCachedPublicClient(300);

  const isUuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      cardIdOrSlug
    );

  const { data: cardRow } = await supabase
    .from("cards")
    .select(CARD_COLUMNS)
    .eq(isUuid ? "id" : "public_slug", cardIdOrSlug)
    .maybeSingle();

  // Cast to the concrete row type — Supabase's generic `.select("*")`
  // result type doesn't always narrow cleanly through this project's
  // hand-written Database type.
  const card = cardRow as Card | null;
  if (!card || !card.is_active) return null;

  const { data: profile } = await supabase
    .from("profiles")
    .select(CARD_PROFILE_COLUMNS)
    .eq("id", card.profile_id)
    .maybeSingle();

  if (!profile) return null;

  return { card, profile: profile as unknown as Profile };
});
