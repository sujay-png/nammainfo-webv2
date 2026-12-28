"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Bell, CalendarClock, CreditCard } from "lucide-react";
import { createClient } from "@/supabase/client";
import { formatDistanceToNow } from "@/lib/utils";
import { PushToggle } from "@/features/push/components/push-toggle";

interface UserNotification {
  id: string;
  kind: "card_tap" | "plan";
  title: string;
  body: string;
  url: string;
  read_at: string | null;
  created_at: string;
}

const REFRESH_MS = 60_000;

/** The signed-in owner's or team member's own alerts: card taps and plan reminders. */
export function UserNotificationsBell() {
  const router = useRouter();
  const [items, setItems] = useState<UserNotification[]>([]);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    // Row-level security returns only this person's rows.
    const { data, error } = await createClient()
      .from("user_notifications" as never)
      .select("id, kind, title, body, url, read_at, created_at")
      .order("created_at", { ascending: false })
      .limit(30);
    setFailed(Boolean(error));
    if (data) setItems(data as unknown as UserNotification[]);
  }, []);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") void load();
    };
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !boxRef.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  const unread = items.filter((n) => !n.read_at);

  async function markRead(ids: string[]) {
    if (ids.length === 0) return;
    const read_at = new Date().toISOString();
    setItems((prev) => prev.map((n) => (ids.includes(n.id) ? { ...n, read_at } : n)));
    const { error } = await createClient()
      .from("user_notifications" as never)
      .update({ read_at } as never)
      .in("id", ids);
    if (error) void load();
  }

  const label = unread.length > 0 ? `Notifications, ${unread.length} unread` : "Notifications";

  return (
    <div ref={boxRef} className="relative shrink-0">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          if (!open) void load();
        }}
        className="relative flex h-10 w-10 items-center justify-center rounded-[5px] border border-[var(--border)] bg-[var(--card)] text-[var(--foreground)] transition-colors hover:bg-[var(--accent)]"
      >
        <Bell size={18} strokeWidth={1.8} />
        {unread.length > 0 && (
          <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-[4px] bg-[var(--primary)] px-1 font-mono text-[9px] font-bold text-[var(--primary-foreground)]">
            {unread.length > 9 ? "9+" : unread.length}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 z-40 mt-2 w-[min(20rem,calc(100vw-2.5rem))] overflow-hidden rounded-[5px] border border-[var(--border)] bg-[var(--card)] shadow-lg">
          <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3">
            <p className="text-sm font-semibold text-[var(--foreground)]">Notifications</p>
            {unread.length > 0 && (
              <button
                type="button"
                onClick={() => markRead(unread.map((n) => n.id))}
                className="text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              >
                Mark all read
              </button>
            )}
          </div>
          {items.length === 0 ? (
            <p className="px-4 py-8 text-center text-xs text-[var(--muted-foreground)]">
              {failed
                ? "Couldn't load notifications. Please try again."
                : "Nothing yet. You'll see it here when someone views your profile."}
            </p>
          ) : (
            <ul className="max-h-80 divide-y divide-[var(--border)] overflow-y-auto">
              {items.map((n) => {
                const Icon = n.kind === "plan" ? CalendarClock : CreditCard;
                return (
                  <li key={n.id}>
                    <button
                      type="button"
                      onClick={() => {
                        if (!n.read_at) void markRead([n.id]);
                        setOpen(false);
                        router.push(n.url);
                      }}
                      className={`flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-[var(--accent)] ${
                        n.read_at ? "" : "bg-[var(--accent)]/50"
                      }`}
                    >
                      <Icon size={16} className="mt-0.5 shrink-0 text-[var(--muted-foreground)]" />
                      <span className="min-w-0 flex-1">
                        <span
                          className={`block text-xs text-[var(--foreground)] ${n.read_at ? "font-medium" : "font-semibold"}`}
                        >
                          {n.title}
                        </span>
                        <span className="mt-0.5 block text-[11px] leading-snug text-[var(--muted-foreground)]">
                          {n.body}
                        </span>
                        <span className="mt-1 block font-mono text-[10px] text-[var(--muted-foreground)]">
                          {formatDistanceToNow(n.created_at)}
                        </span>
                      </span>
                      {!n.read_at && (
                        <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--primary)]" aria-label="Unread" />
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="border-t border-[var(--border)]">
            <PushToggle label="Alerts on this device" description="Even when Namma Info is closed" />
          </div>
        </div>
      )}
    </div>
  );
}
