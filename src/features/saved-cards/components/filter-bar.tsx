"use client";

import { Check, ChevronDown, X } from "lucide-react";
import Sheet from "@/components/ui/sheet";

/**
 * Compact filters for Saved cards and Contacts: one row of small buttons
 * ("People: Everyone", "Label: All", "Branch: All"). Each opens a list with
 * counts, so long lists of team members or labels don't flood the screen.
 */
export function FilterButton({
  label,
  value,
  active,
  onClick,
}: {
  label: string;
  value: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-haspopup="dialog"
      className={`flex h-8 min-w-0 shrink-0 items-center gap-1 rounded-full border pl-3 pr-2 text-xs transition ${
        active
          ? "border-[var(--foreground)] bg-[var(--foreground)] text-[var(--background)]"
          : "border-[var(--border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--muted)]"
      }`}
    >
      <span className={active ? "opacity-70" : "text-[var(--muted-foreground)]"}>{label}:</span>
      <span className="max-w-[9rem] truncate font-medium">{value}</span>
      <ChevronDown size={13} className="shrink-0 opacity-70" />
    </button>
  );
}

export function ClearFilters({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex h-8 shrink-0 items-center gap-1 rounded-full px-2.5 text-xs font-medium text-[var(--muted-foreground)] transition hover:text-[var(--foreground)]"
    >
      <X size={13} /> Clear
    </button>
  );
}

export interface PickerOption {
  value: string;
  label: string;
  count?: number;
  /** Small coloured dot or icon before the label. */
  lead?: React.ReactNode;
  /** Optional second line. */
  hint?: string;
}

export interface PickerSection {
  title?: string;
  options: PickerOption[];
}

/** A list to pick one value from, grouped in sections, with counts. */
export function PickerSheet({
  title,
  sections,
  value,
  onPick,
  onClose,
  footer,
}: {
  title: string;
  sections: PickerSection[];
  value: string;
  onPick: (v: string) => void;
  onClose: () => void;
  footer?: React.ReactNode;
}) {
  return (
    <Sheet title={title} onClose={onClose} zIndex={92} footer={footer}>
      <div className="space-y-4">
        {sections
          .filter((s) => s.options.length > 0)
          .map((s, i) => (
            <div key={s.title ?? i}>
              {s.title && (
                <p className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                  {s.title}
                </p>
              )}
              <ul className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--card)]">
                {s.options.map((o) => {
                  const on = o.value === value;
                  return (
                    <li key={o.value} className="border-b border-[var(--border)] last:border-b-0">
                      <button
                        type="button"
                        onClick={() => {
                          onPick(o.value);
                          onClose();
                        }}
                        aria-pressed={on}
                        className={`flex w-full items-center gap-2.5 px-3.5 py-3 text-left text-sm transition ${on ? "bg-[var(--muted)]" : "hover:bg-[var(--muted)]"}`}
                      >
                        {o.lead}
                        <span className="min-w-0 flex-1">
                          <span className={`block truncate ${on ? "font-semibold" : ""}`}>{o.label}</span>
                          {o.hint && <span className="block truncate text-xs text-[var(--muted-foreground)]">{o.hint}</span>}
                        </span>
                        {typeof o.count === "number" && (
                          <span className="shrink-0 text-xs tabular-nums text-[var(--muted-foreground)]">{o.count}</span>
                        )}
                        <Check size={15} className={`shrink-0 ${on ? "opacity-100" : "opacity-0"}`} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
      </div>
    </Sheet>
  );
}
