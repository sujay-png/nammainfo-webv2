import { NextResponse } from "next/server";
import { waitUntil } from "@vercel/functions";
import { resolveSessionRole } from "@/admin/shared/lib/admin-auth";
import type { createAdminClient } from "@/supabase/admin";
import { runScheduledAlertSweep } from "@/lib/fulfillment/service";
import { AUTO_RESOLVED_BY_NAME, autoResolveActionItems } from "@/lib/fulfillment/action-item-resolution";

export const dynamic = "force-dynamic";

const SWEEP_THROTTLE_MS = 15 * 60 * 1000;
let lastSweepAt = 0;
let sweepPromise: Promise<unknown> | null = null;

const BASE_COLUMNS =
  "id, recipient_role, event_type, severity, title, message, entity_type, entity_id, profile_id, dedupe_key, is_read, created_at";
const RESOLVED_COLUMNS = ", resolved_at, resolved_by_name";

function triggerBackgroundSweep(admin: ReturnType<typeof createAdminClient>) {
  const now = Date.now();
  if (sweepPromise || now - lastSweepAt < SWEEP_THROTTLE_MS) return;
  lastSweepAt = now;
  sweepPromise = runScheduledAlertSweep(admin)
    .catch((err) => console.warn("[Staff Notifications] Background sweep warning:", err))
    .finally(() => {
      sweepPromise = null;
    });
  // Keep the serverless function alive until the sweep finishes (no-op off Vercel).
  waitUntil(sweepPromise);
}

/**
 * GET /api/staff/notifications
 *   ?sweep=1                       also run the throttled alert sweep in the background
 *   ?view=actions                  only `action_required` items (the admin Action Required tab)
 *   ?exclude=action_required       everything except `action_required` (the admin bell)
 */
export async function GET(request: Request) {
  const ctx = await resolveSessionRole(request, ["admin", "designer", "partner"]);
  if (!ctx) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const url = new URL(request.url);
    const sweep = url.searchParams.get("sweep") === "1";
    const actionsOnly = url.searchParams.get("view") === "actions";
    const excludeActions = url.searchParams.get("exclude") === "action_required";

    // Start throttled sweep asynchronously without blocking the notifications response
    if (sweep && (ctx.role === "admin" || ctx.role === "partner")) {
      triggerBackgroundSweep(ctx.admin);
    }

    const runQuery = (columns: string) => {
      let query = ctx.admin
        .from("staff_notifications")
        .select(columns)
        .eq("recipient_role", ctx.role)
        .order("created_at", { ascending: false })
        .limit(actionsOnly ? 500 : 200);

      if (actionsOnly) query = query.eq("severity", "action_required");
      if (excludeActions) query = query.neq("severity", "action_required");
      if (ctx.role === "partner") query = query.eq("recipient_user_id", ctx.userId);
      return query;
    };

    // The resolved_* columns come from a later migration; fall back without them.
    let { data, error } = await runQuery(BASE_COLUMNS + RESOLVED_COLUMNS);
    let missingResolvedColumns = false;
    if (error) {
      const retry = await runQuery(BASE_COLUMNS);
      data = retry.data;
      error = retry.error;
      missingResolvedColumns = !error;
    }
    if (error) {
      // Graceful fallback if table hasn't been migrated yet
      return NextResponse.json({ notifications: [], unreadCount: 0, missingTable: true });
    }

    const notifications = (data || []) as any[];

    // Close open items whose work the system can already see is done (e.g. an affiliate
    // request that was approved or rejected), so the list and counts are right on load.
    if (actionsOnly && ctx.role === "admin" && !missingResolvedColumns) {
      const open = notifications.filter((n) => n.severity === "action_required" && !n.resolved_at);
      const nowIso = new Date().toISOString();
      const closed = new Set(await autoResolveActionItems(ctx.admin, open, nowIso));
      for (const n of notifications) {
        if (closed.has(n.id)) {
          n.resolved_at = nowIso;
          n.resolved_by_name = AUTO_RESOLVED_BY_NAME;
          n.is_read = true;
        }
      }
    }

    const unreadCount = notifications.filter((n) => !n.is_read).length;
    const openCount = actionsOnly ? notifications.filter((n) => !n.resolved_at).length : undefined;

    return NextResponse.json({ notifications, unreadCount, openCount, missingResolvedColumns });
  } catch (err: any) {
    console.error("[Staff Notifications API] GET error:", err);
    return NextResponse.json({ notifications: [], unreadCount: 0 });
  }
}

/**
 * PATCH /api/staff/notifications
 *   { notificationId }             mark one read
 *   { markAllRead: true }          mark all read (optionally { exclude: "action_required" })
 *   { resolveId, resolved }        admin only: move an Action Required item to Done (or back to New)
 */
export async function PATCH(request: Request) {
  const ctx = await resolveSessionRole(request, ["admin", "designer", "partner"]);
  if (!ctx) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await request.json().catch(() => ({}));
    const { notificationId, markAllRead, exclude, resolveId, resolved } = body;
    const nowIso = new Date().toISOString();

    if (resolveId) {
      if (ctx.role !== "admin") {
        return NextResponse.json({ error: "Only admins can complete action items." }, { status: 403 });
      }
      const isDone = resolved !== false;
      const { data, error } = await ctx.admin
        .from("staff_notifications")
        .update(
          isDone
            ? { resolved_at: nowIso, resolved_by: ctx.userId, resolved_by_name: ctx.name, is_read: true, read_at: nowIso }
            : { resolved_at: null, resolved_by: null, resolved_by_name: null }
        )
        .eq("id", resolveId)
        .eq("recipient_role", "admin")
        .eq("severity", "action_required")
        .select("id, resolved_at, resolved_by_name")
        .maybeSingle();

      if (error) {
        // Details stay in the server log (e.g. the resolved_* columns not migrated yet).
        console.error("[Staff Notifications API] Failed to update action item:", error);
        return NextResponse.json(
          { error: "Couldn't update this item. Please try again." },
          { status: 500 }
        );
      }
      if (!data) {
        return NextResponse.json({ error: "Action item not found." }, { status: 404 });
      }
      return NextResponse.json({ success: true, item: data });
    }

    if (markAllRead) {
      let query = ctx.admin
        .from("staff_notifications")
        .update({ is_read: true, read_at: nowIso })
        .eq("recipient_role", ctx.role)
        .eq("is_read", false);

      if (exclude === "action_required") {
        query = query.neq("severity", "action_required");
      }
      if (ctx.role === "partner") {
        query = query.eq("recipient_user_id", ctx.userId);
      }
      await query;
      return NextResponse.json({ success: true });
    }

    if (notificationId) {
      let query = ctx.admin
        .from("staff_notifications")
        .update({ is_read: true, read_at: nowIso })
        .eq("id", notificationId)
        .eq("recipient_role", ctx.role);

      if (ctx.role === "partner") {
        query = query.eq("recipient_user_id", ctx.userId);
      }
      await query;
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: "notificationId, markAllRead or resolveId is required" }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Failed to update notifications" }, { status: 500 });
  }
}
