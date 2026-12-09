import { NextResponse } from "next/server";
import { createClient as createCookieServerClient } from "@/lib/supabase/server";
import { getAdminSupabase } from "./supabase-admin";

export type AdminAuthCheck =
  | { authorized: true; userId: string; adminSupabase: Awaited<ReturnType<typeof getAdminSupabase>> }
  | { authorized: false; response: NextResponse };

export type StaffAuthCheck =
  | {
      authorized: true;
      userId: string;
      role: "admin" | "designer";
      adminSupabase: Awaited<ReturnType<typeof getAdminSupabase>>;
    }
  | { authorized: false; response: NextResponse };

export type SessionRoleResult = {
  userId: string;
  role: "admin" | "designer" | "partner";
  name: string;
  admin: Awaited<ReturnType<typeof getAdminSupabase>>;
};

export type PartnerAuthCheck =
  | {
      authorized: true;
      userId: string;
      isAdmin: boolean;
      isPartner: boolean;
      profile: any;
      adminSupabase: Awaited<ReturnType<typeof getAdminSupabase>>;
    }
  | { authorized: false; response: NextResponse };

/**
 * Verifies the caller's JWT locally using `getClaims()` (supporting Bearer header
 * or session cookies) without making a network round trip to `/auth/v1/user`.
 */
export async function resolveAuthenticatedUserId(
  sessionClient: Awaited<ReturnType<typeof createCookieServerClient>>,
  request?: Request
): Promise<string | null> {
  const authHeader =
    request?.headers?.get("authorization") || request?.headers?.get("Authorization");
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.substring(7).trim();
    if (token) {
      const { data: tokenClaims, error: tokenError } = await sessionClient.auth.getClaims(token);
      if (!tokenError && tokenClaims?.claims?.sub) {
        return tokenClaims.claims.sub;
      }
    }
  }

  const { data: cookieClaims, error: cookieError } = await sessionClient.auth.getClaims();
  if (!cookieError && cookieClaims?.claims?.sub) {
    return cookieClaims.claims.sub;
  }

  return null;
}

type StaffRoleFlags = { isAdmin: boolean; isDesigner: boolean };

/**
 * Short-lived, per-instance cache of each user's staff role. Every admin API call
 * otherwise re-reads `profiles` before doing its real work; on a warm serverless
 * instance this saves one database round trip per click. A role change (e.g. revoking
 * admin) takes effect within STAFF_ROLE_CACHE_TTL_MS.
 */
const STAFF_ROLE_CACHE_TTL_MS = 60_000;
const staffRoleCache = new Map<string, { flags: StaffRoleFlags; expiresAt: number }>();

async function loadStaffRoleFlags(
  sessionClient: Awaited<ReturnType<typeof createCookieServerClient>>,
  userId: string,
  logTag: string
): Promise<StaffRoleFlags | null> {
  const cached = staffRoleCache.get(userId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.flags;
  }

  let profile: any = null;
  const { data: profileWithRole, error: profileError } = await sessionClient
    .from("profiles")
    .select("is_admin, role")
    .eq("id", userId)
    .maybeSingle();

  if (profileError) {
    console.warn(`[${logTag}] Role column check failed, falling back to is_admin:`, profileError.message);
    const { data: fallback } = await sessionClient
      .from("profiles")
      .select("is_admin")
      .eq("id", userId)
      .maybeSingle();
    profile = fallback;
  } else {
    profile = profileWithRole;
  }

  if (!profile) {
    staffRoleCache.delete(userId);
    return null;
  }

  const flags: StaffRoleFlags = {
    isAdmin: Boolean(profile.is_admin || profile.role === "admin"),
    isDesigner: profile.role === "designer",
  };
  // Only cache lookups that grant access; denials are always re-checked.
  if (flags.isAdmin || flags.isDesigner) {
    staffRoleCache.set(userId, { flags, expiresAt: Date.now() + STAFF_ROLE_CACHE_TTL_MS });
  } else {
    staffRoleCache.delete(userId);
  }
  return flags;
}

/**
 * Server-side security guard for strictly Platform Administrator API routes.
 */
export async function requireAdminAuth(request?: Request): Promise<AdminAuthCheck> {
  try {
    const sessionClient = await createCookieServerClient();
    const userId = await resolveAuthenticatedUserId(sessionClient, request);

    if (!userId) {
      return {
        authorized: false,
        response: NextResponse.json(
          { error: "Authentication required. Please sign in as an administrator." },
          { status: 401 }
        ),
      };
    }

    const flags = await loadStaffRoleFlags(sessionClient, userId, "requireAdminAuth");
    const isAdmin = Boolean(flags?.isAdmin);

    if (!flags || !isAdmin) {
      return {
        authorized: false,
        response: NextResponse.json(
          { error: "Access denied. Platform administrator privileges required." },
          { status: 403 }
        ),
      };
    }

    const adminSupabase = await getAdminSupabase();
    return {
      authorized: true,
      userId,
      adminSupabase,
    };
  } catch (err: any) {
    console.error("[requireAdminAuth] Exception:", err);
    return {
      authorized: false,
      response: NextResponse.json(
        { error: "Authorization verification failed." },
        { status: 500 }
      ),
    };
  }
}

/**
 * Server-side security guard for Staff (Admin & Designer) API routes.
 */
export async function requireStaffAuth(request?: Request): Promise<StaffAuthCheck> {
  try {
    const sessionClient = await createCookieServerClient();
    const userId = await resolveAuthenticatedUserId(sessionClient, request);

    if (!userId) {
      return {
        authorized: false,
        response: NextResponse.json(
          { error: "Authentication required. Please sign in to access the staff portal." },
          { status: 401 }
        ),
      };
    }

    const flags = await loadStaffRoleFlags(sessionClient, userId, "requireStaffAuth");
    const isAdmin = Boolean(flags?.isAdmin);
    const isDesigner = Boolean(flags?.isDesigner);

    if (!flags || (!isAdmin && !isDesigner)) {
      return {
        authorized: false,
        response: NextResponse.json(
          { error: "Access denied. Platform staff privileges required." },
          { status: 403 }
        ),
      };
    }

    const adminSupabase = await getAdminSupabase();
    return {
      authorized: true,
      userId,
      role: !isAdmin && isDesigner ? "designer" : "admin",
      adminSupabase,
    };
  } catch (err: any) {
    console.error("[requireStaffAuth] Exception:", err);
    return {
      authorized: false,
      response: NextResponse.json(
        { error: "Staff authorization verification failed." },
        { status: 500 }
      ),
    };
  }
}

/**
 * Shared role resolver for Admin, Designer, and Partner API endpoints (`notifications`, `followups`).
 */
export async function resolveSessionRole(
  request?: Request,
  allowedRoles: Array<"admin" | "designer" | "partner"> = ["admin", "designer", "partner"]
): Promise<SessionRoleResult | null> {
  const sessionClient = await createCookieServerClient();
  const userId = await resolveAuthenticatedUserId(sessionClient, request);
  if (!userId) return null;

  const admin = await getAdminSupabase();
  const { data: profile } = await admin
    .from("profiles")
    .select("id, is_admin, role, is_partner, is_campaign_manager, owner_name, business_name")
    .eq("id", userId)
    .maybeSingle();

  if (!profile) return null;
  const isAdmin = Boolean(profile.is_admin || profile.role === "admin");
  const isDesigner = !isAdmin && profile.role === "designer";
  const isPartner = Boolean(
    !isAdmin &&
      !isDesigner &&
      ((profile as any).is_partner ||
        profile.is_campaign_manager ||
        profile.role === "partner" ||
        profile.role === "campaign_manager")
  );

  const resolvedRole: "admin" | "designer" | "partner" | null = isAdmin
    ? "admin"
    : isDesigner
    ? "designer"
    : isPartner
    ? "partner"
    : null;

  if (!resolvedRole || !allowedRoles.includes(resolvedRole)) {
    return null;
  }

  return {
    userId,
    role: resolvedRole,
    name:
      profile.owner_name ||
      profile.business_name ||
      (resolvedRole === "admin" ? "Admin" : resolvedRole === "designer" ? "Designer" : "Partner"),
    admin,
  };
}

/**
 * Server-side security guard for `/api/campaign/*` and `/api/partner/*` endpoints.
 */
export async function requirePartnerAuth(
  request?: Request,
  options?: { allowAdmin?: boolean }
): Promise<PartnerAuthCheck> {
  try {
    const sessionClient = await createCookieServerClient();
    const userId = await resolveAuthenticatedUserId(sessionClient, request);

    if (!userId) {
      return {
        authorized: false,
        response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
      };
    }

    const adminSupabase = await getAdminSupabase();
    const { data: profile } = await adminSupabase
      .from("profiles")
      .select(
        "id, is_partner, is_campaign_manager, role, is_admin, account_type, business_name, owner_name, email, phone, slug, username"
      )
      .eq("id", userId)
      .maybeSingle();

    const isAdmin = Boolean(profile?.is_admin || profile?.role === "admin");
    const isPartner = Boolean(
      (profile as any)?.is_partner ||
        profile?.is_campaign_manager ||
        profile?.role === "partner" ||
        profile?.role === "campaign_manager"
    );

    if (!profile || (!isPartner && !(options?.allowAdmin && isAdmin))) {
      return {
        authorized: false,
        response: NextResponse.json(
          { error: "Forbidden: Not an authorized Partner" },
          { status: 403 }
        ),
      };
    }

    return {
      authorized: true,
      userId,
      isAdmin,
      isPartner,
      profile,
      adminSupabase,
    };
  } catch (err: any) {
    console.error("[requirePartnerAuth] Exception:", err);
    return {
      authorized: false,
      response: NextResponse.json(
        { error: err?.message || "Authorization verification failed" },
        { status: 500 }
      ),
    };
  }
}
