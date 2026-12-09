import type { StaffNotificationItem } from "@/admin/widgets/notifications/ui/StaffNotificationsBell";

/**
 * Action Required items: `staff_notifications` rows with severity `action_required`.
 * "New" = not yet marked done, "Done" = `resolved_at` set.
 *
 * One shared store, so the sidebar count and the Action Required tab always agree.
 */
export type ActionItem = StaffNotificationItem;

export interface ActionItemsState {
  items: ActionItem[];
  openCount: number;
  /** The database has not got the resolved_* columns yet (migration not applied). */
  missingResolvedColumns: boolean;
}

const REUSE_MS = 5_000;
let state: ActionItemsState | null = null;
let fetchedAt = 0;
let inFlight: Promise<ActionItemsState> | null = null;
const listeners = new Set<(s: ActionItemsState) => void>();

function publish(next: ActionItemsState) {
  state = next;
  listeners.forEach((fn) => fn(next));
}

function withItems(items: ActionItem[], missingResolvedColumns = state?.missingResolvedColumns ?? false): ActionItemsState {
  return {
    items,
    openCount: items.filter((i) => !i.resolved_at).length,
    missingResolvedColumns,
  };
}

export function subscribeActionItems(fn: (s: ActionItemsState) => void): () => void {
  listeners.add(fn);
  if (state) fn(state);
  return () => {
    listeners.delete(fn);
  };
}

export function peekActionItems(): ActionItemsState | null {
  return state;
}

export async function fetchActionItems(force = false): Promise<ActionItemsState> {
  if (!force && state && Date.now() - fetchedAt < REUSE_MS) return state;
  if (inFlight) return inFlight;

  const promise = (async () => {
    const res = await fetch("/api/staff/notifications?view=actions", { cache: "no-store" });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || "Failed to load action items");
    }
    const json = await res.json();
    const next = withItems(
      ((json.notifications || []) as ActionItem[]).filter((n) => n.severity === "action_required"),
      Boolean(json.missingResolvedColumns)
    );
    fetchedAt = Date.now();
    publish(next);
    return next;
  })().finally(() => {
    if (inFlight === promise) inFlight = null;
  });

  inFlight = promise;
  return promise;
}

/** Mark an item done (or move it back to New). Optimistic; reverts if the save fails. */
export async function setActionItemDone(id: string, done: boolean): Promise<void> {
  const before = state;
  if (state) {
    publish(
      withItems(
        state.items.map((i) =>
          i.id === id
            ? {
                ...i,
                is_read: done ? true : i.is_read,
                resolved_at: done ? new Date().toISOString() : null,
                resolved_by_name: done ? i.resolved_by_name ?? null : null,
              }
            : i
        )
      )
    );
  }

  const res = await fetch("/api/staff/notifications", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ resolveId: id, resolved: done }),
  });

  if (!res.ok) {
    if (before) publish(before);
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || "Failed to update action item");
  }

  const json = await res.json().catch(() => null);
  if (state && json?.item) {
    publish(
      withItems(
        state.items.map((i) =>
          i.id === id
            ? { ...i, resolved_at: json.item.resolved_at, resolved_by_name: json.item.resolved_by_name }
            : i
        )
      )
    );
  }
}

/** Opening an item marks it read (it stays in New until marked done). */
export function markActionItemRead(id: string): void {
  if (state) {
    publish(withItems(state.items.map((i) => (i.id === id ? { ...i, is_read: true } : i))));
  }
  fetch("/api/staff/notifications", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ notificationId: id }),
  }).catch(() => {});
}
