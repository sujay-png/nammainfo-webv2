"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  CreditCard,
  FileImage,
  IdCard,
  RefreshCw,
  RotateCcw,
  Search,
  UserCheck,
  Wallet,
  ClipboardList,
} from "lucide-react";
import { Button } from "@/admin/shared/ui/Button";
import { Modal } from "@/admin/shared/ui/Modal";
import {
  fetchActionItems,
  peekActionItems,
  setActionItemDone,
  subscribeActionItems,
  type ActionItem,
  type ActionItemsState,
} from "@/admin/entities/action-item/api/action-items-api";

interface ActionRequiredViewProps {
  isActive: boolean;
  /** Take the admin to the place where this item is handled (company details, orders, …). */
  onOpenItem: (item: ActionItem) => void;
}

type ListTab = "new" | "done";

/** What each kind of item is and where clicking it takes you. */
function describeItem(item: ActionItem): { label: string; destination: string; Icon: React.ElementType } {
  const t = item.event_type;
  if (t.startsWith("payment_")) return { label: "Payment", destination: "Card production", Icon: CreditCard };
  if (t === "trial_applied") return { label: "Free trial request", destination: "Company status", Icon: ClipboardList };
  if (t === "employee_card_submitted" || t === "branch_card_submitted")
    return { label: "Card details submitted", destination: "Team members", Icon: IdCard };
  if (t === "company_template_uploaded") return { label: "Card template", destination: "Company overview", Icon: FileImage };
  if (t === "affiliate_request_submitted") return { label: "Affiliate request", destination: "Affiliate requests", Icon: UserCheck };
  if (t === "partner_withdrawal_requested") return { label: "Withdrawal", destination: "Partners", Icon: Wallet };
  return { label: "Action", destination: "Details", Icon: ClipboardList };
}

function formatWhen(iso: string) {
  const diffMin = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

export const ActionRequiredView: React.FC<ActionRequiredViewProps> = ({ isActive, onOpenItem }) => {
  const [data, setData] = useState<ActionItemsState | null>(() => peekActionItems());
  const [loading, setLoading] = useState(!peekActionItems());
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<ListTab>("new");
  const [search, setSearch] = useState("");
  const [confirmItem, setConfirmItem] = useState<ActionItem | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => subscribeActionItems(setData), []);

  const load = async (force = false) => {
    setLoading(true);
    setError(null);
    try {
      await fetchActionItems(force);
    } catch (err: any) {
      setError(err?.message || "Failed to load action items");
    } finally {
      setLoading(false);
    }
  };

  // Refresh each time the tab is shown.
  useEffect(() => {
    if (isActive) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive]);

  const items = data?.items ?? [];
  const newItems = useMemo(() => items.filter((i) => !i.resolved_at), [items]);
  const doneItems = useMemo(
    () =>
      items
        .filter((i) => i.resolved_at)
        .sort((a, b) => new Date(b.resolved_at!).getTime() - new Date(a.resolved_at!).getTime()),
    [items]
  );

  const visible = useMemo(() => {
    const list = tab === "new" ? newItems : doneItems;
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (i) => i.title.toLowerCase().includes(q) || i.message.toLowerCase().includes(q)
    );
  }, [tab, newItems, doneItems, search]);

  const confirmDone = async () => {
    if (!confirmItem) return;
    setSaving(true);
    setError(null);
    try {
      await setActionItemDone(confirmItem.id, true);
      setConfirmItem(null);
    } catch (err: any) {
      setError(err?.message || "Failed to mark as done");
      setConfirmItem(null);
    } finally {
      setSaving(false);
    }
  };

  const moveBackToNew = async (item: ActionItem) => {
    setError(null);
    try {
      await setActionItemDone(item.id, false);
    } catch (err: any) {
      setError(err?.message || "Failed to move back to New");
    }
  };

  return (
    <div className="flex flex-1 flex-col min-w-0">
      <header className="sticky top-0 z-20 flex flex-col sm:flex-row sm:items-center sm:justify-between border-b border-[var(--border)] bg-[var(--card)] px-6 py-4 gap-3 shrink-0">
        <div>
          <h2 className="font-headline text-lg font-bold text-[var(--foreground)]">Action Required</h2>
          <p className="text-xs text-[var(--muted-foreground)]">
            Payments, trial requests and card details waiting on the team. Open an item to handle it, then mark it done.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => load(true)} isLoading={loading}>
          {!loading && <RefreshCw size={13} />}
          <span>Refresh</span>
        </Button>
      </header>

      <main className="p-6 space-y-4 pb-16">
        {error && (
          <div className="rounded-[5px] border border-[var(--border)] bg-[var(--card)] px-4 py-2.5 text-xs text-[var(--foreground)]">
            {error}
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-center gap-1.5">
            {(
              [
                { id: "new", label: "New", count: newItems.length },
                { id: "done", label: "Done", count: doneItems.length },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`flex items-center gap-2 rounded-[5px] px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                  tab === t.id
                    ? "bg-[var(--foreground)] text-[var(--background)]"
                    : "border border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                }`}
              >
                <span>{t.label}</span>
                <span
                  className={`font-mono text-[10px] font-bold px-1.5 py-0.5 rounded-[4px] ${
                    tab === t.id
                      ? "bg-[var(--background)] text-[var(--foreground)]"
                      : "border border-[var(--border)] text-[var(--foreground)]"
                  }`}
                >
                  {t.count}
                </span>
              </button>
            ))}
          </div>

          <div className="relative sm:w-64">
            <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted-foreground)]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by company or message..."
              className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--background)] pl-8 pr-2.5 py-1.5 text-xs text-[var(--foreground)] outline-none focus:border-[var(--foreground)]"
            />
          </div>
        </div>

        <div className="rounded-[5px] border border-[var(--border)] bg-[var(--card)] divide-y divide-[var(--border)]">
          {loading && items.length === 0 ? (
            <div className="py-12 text-center text-xs text-[var(--muted-foreground)]">Loading action items...</div>
          ) : visible.length === 0 ? (
            <div className="py-12 px-4 text-center text-xs text-[var(--muted-foreground)] space-y-1.5">
              <CheckCircle2 size={22} className="mx-auto opacity-60" />
              <p className="font-semibold text-[var(--foreground)]">
                {search.trim()
                  ? "No items match your search"
                  : tab === "new"
                  ? "Nothing waiting. All caught up."
                  : "No completed items yet"}
              </p>
            </div>
          ) : (
            visible.map((item) => {
              const { label, destination, Icon } = describeItem(item);
              const isDone = Boolean(item.resolved_at);
              return (
                <div
                  key={item.id}
                  className={`flex flex-col sm:flex-row sm:items-center gap-3 p-4 ${
                    !isDone && !item.is_read ? "bg-[var(--accent)]/20" : ""
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onOpenItem(item)}
                    className="flex flex-1 items-start gap-3 min-w-0 text-left cursor-pointer group"
                    title={`Open ${destination}`}
                  >
                    <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[5px] border border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]">
                      <Icon size={15} />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`text-sm truncate text-[var(--foreground)] group-hover:underline ${
                            !isDone && !item.is_read ? "font-bold" : "font-semibold"
                          }`}
                        >
                          {item.title}
                        </span>
                        <span className="rounded-[4px] border border-[var(--border)] px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-[var(--muted-foreground)] shrink-0">
                          {label}
                        </span>
                      </div>
                      <p className="text-xs text-[var(--muted-foreground)] leading-relaxed">{item.message}</p>
                      <p className="font-mono text-[10px] text-[var(--muted-foreground)]">
                        {isDone
                          ? `Done ${formatWhen(item.resolved_at!)}${item.resolved_by_name ? ` by ${item.resolved_by_name}` : ""} · received ${formatWhen(item.created_at)}`
                          : `Received ${formatWhen(item.created_at)}`}
                      </p>
                    </div>
                  </button>

                  <div className="flex items-center gap-2 shrink-0 sm:pl-2">
                    <Button variant="outline" size="sm" onClick={() => onOpenItem(item)}>
                      <span>Open</span>
                      <ArrowRight size={13} />
                    </Button>
                    {isDone ? (
                      <Button variant="ghost" size="sm" onClick={() => moveBackToNew(item)}>
                        <RotateCcw size={13} />
                        <span>Move to New</span>
                      </Button>
                    ) : (
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => setConfirmItem(item)}
                      >
                        <CheckCircle2 size={13} />
                        <span>Mark as done</span>
                      </Button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </main>

      {confirmItem && (
        <Modal
          isOpen={Boolean(confirmItem)}
          onClose={() => !saving && setConfirmItem(null)}
          title="Mark as done?"
          maxWidth="sm"
        >
          <div className="space-y-4">
            <p className="text-xs text-[var(--muted-foreground)] leading-relaxed">
              <span className="font-semibold text-[var(--foreground)]">{confirmItem.title}</span> will move to the Done
              list with your name and today&apos;s date. You can move it back to New later if needed.
            </p>
            <div className="flex items-center justify-end gap-2 pt-3 border-t border-[var(--border)]">
              <Button variant="secondary" size="sm" onClick={() => setConfirmItem(null)} disabled={saving}>
                Cancel
              </Button>
              <Button variant="primary" size="sm" onClick={confirmDone} isLoading={saving}>
                Yes, mark as done
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};
