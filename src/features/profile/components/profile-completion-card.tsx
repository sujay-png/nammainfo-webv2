"use client";

import { useState } from "react";
import Link from "next/link";
import { Check, ChevronDown, ChevronRight, CircleDashed } from "lucide-react";
import { calculateProfileCompletion, type CompletionItem } from "@/lib/profile-completion";
import type { Profile } from "@/supabase/database-types";

/**
 * How complete the owner's profile is: a bar with the percentage and a
 * checklist (done / still to do). Used on Home and on the Profile screen.
 *  - onFix: on the Profile screen, opens the right editor directly.
 *    Without it, each missing item links to /dashboard/profile?fix=<id>.
 */
export default function ProfileCompletionCard({
  profile,
  onFix,
  defaultOpen = false,
  compact = false,
}: {
  profile: Profile;
  onFix?: (item: CompletionItem) => void;
  defaultOpen?: boolean;
  /** Smaller, for the Profile screen. */
  compact?: boolean;
}) {
  const { items, percentage, completedCount, totalCount, missingItems } = calculateProfileCompletion(
    profile as unknown as Parameters<typeof calculateProfileCompletion>[0]
  );
  const [open, setOpen] = useState(defaultOpen);
  const done = percentage === 100;
  const list = open ? [...missingItems, ...items.filter((i) => i.done)] : missingItems.slice(0, 3);

  return (
    <section
      aria-label="Profile completion"
      className={`rounded-[5px] border border-[var(--border)] bg-[var(--card)] ${compact ? "p-3.5" : "p-4"}`}
    >
      <div className="mb-2 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-[var(--foreground)]">
            {done ? "Profile complete" : "Profile completion"}
          </p>
          <p className="text-xs text-[var(--muted-foreground)]">
            {completedCount} of {totalCount} done
            {!done && ` · ${missingItems.length} left`}
          </p>
        </div>
        <span
          className={`font-mono text-lg font-semibold tabular-nums ${done ? "text-emerald-600 dark:text-emerald-400" : "text-[var(--primary)]"}`}
        >
          {percentage}%
        </span>
      </div>

      <div
        className="h-1.5 overflow-hidden rounded-full bg-[var(--muted)]"
        role="progressbar"
        aria-valuenow={percentage}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className={`h-full rounded-full transition-all duration-500 ${done ? "bg-emerald-500" : "bg-[var(--primary)]"}`}
          style={{ width: `${percentage}%` }}
        />
      </div>

      {list.length > 0 && (
        <ul className="mt-3 space-y-1.5">
          {list.map((item) => (
            <li key={item.id}>
              {item.done ? (
                <div className="flex items-center gap-2 rounded-[5px] px-3 py-2 text-xs text-[var(--muted-foreground)]">
                  <Check size={14} className="shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <span className="truncate">{item.label}</span>
                </div>
              ) : onFix ? (
                <button
                  type="button"
                  onClick={() => onFix(item)}
                  className="flex w-full items-center gap-2 rounded-[5px] bg-[var(--muted)] px-3 py-2.5 text-left text-xs text-[var(--foreground)] transition-colors hover:bg-[var(--accent)]"
                >
                  <CircleDashed size={14} className="shrink-0 text-[var(--muted-foreground)]" />
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  <span className="shrink-0 font-medium text-[var(--primary)]">Add</span>
                </button>
              ) : (
                <Link
                  href={item.href}
                  className="flex items-center gap-2 rounded-[5px] bg-[var(--muted)] px-3 py-2.5 text-xs text-[var(--foreground)] transition-colors hover:bg-[var(--accent)]"
                >
                  <CircleDashed size={14} className="shrink-0 text-[var(--muted-foreground)]" />
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  <ChevronRight size={14} className="shrink-0 text-[var(--muted-foreground)]" />
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}

      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="mt-2 flex w-full items-center justify-center gap-1 rounded-[5px] py-1.5 text-xs font-medium text-[var(--muted-foreground)] transition hover:text-[var(--foreground)]"
      >
        {open ? "Show less" : done ? "See checklist" : `See full checklist (${totalCount})`}
        <ChevronDown size={13} className={`transition ${open ? "rotate-180" : ""}`} />
      </button>
    </section>
  );
}
