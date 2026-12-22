"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Files, FilePlus2, Loader2 } from "lucide-react";
import type { CompanyBill } from "@/app/api/admin/companies/[id]/invoices/route";
import { InvoicePanel } from "@/admin/shared/ui/InvoicePanel";
import { BillingFields } from "@/components/checkout-billing";
import {
  DELIVERY_CHARGE,
  GST_PERCENT,
  formatRupees,
  validateBillingDetails,
  type BillingDetails,
} from "@/lib/billing/gst";

/** The company's bills, each with download and email. Old payments can be given an invoice. */
export function CompanyInvoices({ companyId }: { companyId: string }) {
  const [bills, setBills] = useState<CompanyBill[] | null>(null);
  const [billing, setBilling] = useState<BillingDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Orders picked for one combined invoice; null when not combining. */
  const [combining, setCombining] = useState<Set<string> | null>(null);
  const latestLoad = useRef(0);

  const load = useCallback(async () => {
    const thisLoad = ++latestLoad.current;
    try {
      const res = await fetch(`/api/admin/companies/${companyId}/invoices`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      if (thisLoad !== latestLoad.current) return;
      setBills(data.bills);
      setBilling(data.billing);
    } catch (err) {
      if (thisLoad !== latestLoad.current) return;
      setError((err instanceof Error && err.message) || "Could not load the invoices.");
    }
  }, [companyId]);

  useEffect(() => {
    setBills(null);
    setError(null);
    setCombining(null);
    load();
    return () => {
      latestLoad.current++;
    };
  }, [load]);

  const open = bills?.filter((b) => b.createForOrderId) ?? [];
  const canCombine = Boolean(billing) && open.length >= 2;

  // Start with the payments made the same day as the latest one: usually bought together.
  const startCombining = () => {
    const day = (iso: string) => new Date(iso).toDateString();
    const latest = day(open[0].paidAt);
    setCombining(new Set(open.filter((b) => day(b.paidAt) === latest).map((b) => b.createForOrderId!)));
  };
  const toggle = (orderId: string) =>
    setCombining((current) => {
      const next = new Set(current);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });

  return (
    <div className="rounded-[5px] border border-[var(--border)] bg-[var(--card)] p-4 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="font-headline text-xs font-bold uppercase tracking-wider text-[var(--foreground)]">Invoices</h4>
          <p className="text-[11px] text-[var(--muted-foreground)] mt-0.5">
            {combining
              ? "Select the payments to put on one invoice."
              : "Download a tax invoice, or email it to the customer. You can change the address before sending."}
          </p>
        </div>
        {canCombine && !combining && (
          <button type="button" onClick={startCombining} className={`${BUTTON} shrink-0 text-xs`}>
            <Files size={13} />
            <span>Combine into one invoice</span>
          </button>
        )}
      </div>

      {error ? (
        <p className="text-xs text-red-600 dark:text-red-400">{error}</p>
      ) : !bills ? (
        <div className="skeleton h-24 rounded-[5px]" />
      ) : bills.length === 0 ? (
        <p className="text-xs text-[var(--muted-foreground)]">No payments yet.</p>
      ) : (
        <div className="max-h-96 space-y-2 overflow-y-auto">
          {bills.map((bill) =>
            bill.invoice ? (
              <InvoicePanel key={bill.key} invoice={bill.invoice}>
                <BillHeading bill={bill} />
              </InvoicePanel>
            ) : (
              <div key={bill.key} className="rounded-[5px] border border-[var(--border)] p-3 space-y-1 text-xs">
                {combining && bill.createForOrderId ? (
                  <label className="flex cursor-pointer items-start gap-2.5">
                    <input
                      type="checkbox"
                      checked={combining.has(bill.createForOrderId)}
                      onChange={() => toggle(bill.createForOrderId!)}
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 cursor-pointer accent-[var(--foreground)]"
                    />
                    <div className="min-w-0 flex-1">
                      <BillHeading bill={bill} />
                    </div>
                  </label>
                ) : (
                  <BillHeading bill={bill} />
                )}
                {combining ? (
                  !bill.createForOrderId && (
                    <p className="text-[11px] text-[var(--muted-foreground)]">No tax invoice for this order.</p>
                  )
                ) : bill.createForOrderId && billing ? (
                  <CreateInvoice
                    orderId={bill.createForOrderId}
                    amount={bill.amount}
                    initialBilling={billing}
                    onCreated={load}
                  />
                ) : (
                  <p className="text-[11px] text-[var(--muted-foreground)]">No tax invoice for this order.</p>
                )}
              </div>
            )
          )}
        </div>
      )}

      {combining && bills && billing && (
        <CombineInvoice
          companyId={companyId}
          orderIds={open.map((b) => b.createForOrderId!).filter((id) => combining.has(id))}
          amount={open.filter((b) => combining.has(b.createForOrderId!)).reduce((sum, b) => sum + b.amount, 0)}
          initialBilling={billing}
          onCancel={() => setCombining(null)}
          onCreated={async () => {
            setCombining(null);
            await load();
          }}
        />
      )}
    </div>
  );
}

const BUTTON =
  "inline-flex items-center gap-1.5 rounded-[5px] border border-[var(--border)] px-3 py-1.5 font-semibold text-[var(--foreground)] hover:bg-[var(--accent)] disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed transition";

function CombineInvoice({
  companyId,
  orderIds,
  amount,
  initialBilling,
  onCancel,
  onCreated,
}: {
  companyId: string;
  orderIds: string[];
  amount: number;
  initialBilling: BillingDetails;
  onCancel: () => void;
  onCreated: () => Promise<void>;
}) {
  const [billing, setBilling] = useState(initialBilling);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    const invalid = validateBillingDetails(billing);
    if (invalid) {
      setError(invalid);
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/companies/${companyId}/invoices`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderIds, billing }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      await onCreated();
    } catch (err) {
      setError((err instanceof Error && err.message) || "Could not create the invoice.");
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="rounded-[5px] border border-[var(--border)] p-3 space-y-2 text-xs">
      <div className="flex items-center justify-between gap-3">
        <p className="font-semibold text-[var(--foreground)]">
          {orderIds.length} {orderIds.length === 1 ? "payment" : "payments"} selected
        </p>
        <span className="font-mono font-semibold text-[var(--foreground)]">{formatRupees(amount)}</span>
      </div>
      <BillingFields
        value={billing}
        onChange={setBilling}
        disabled={creating}
        locationLabel="Customer is outside Karnataka"
      />
      <p className="text-[11px] text-[var(--muted-foreground)]">
        All selected payments go on one invoice, one line each. Priced like checkout: each amount paid is the price,
        plus one {formatRupees(DELIVERY_CHARGE)} delivery charge and {GST_PERCENT}% GST. The invoice gets today&apos;s
        date and the next invoice number, and can&apos;t be changed afterwards. It is not emailed until you send it.
      </p>
      {error && <p className="text-[11px] text-red-600 dark:text-red-400">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} disabled={creating} className={BUTTON}>
          Cancel
        </button>
        <button type="button" onClick={create} disabled={creating || orderIds.length < 2} className={BUTTON}>
          {creating ? <Loader2 size={13} className="animate-spin" /> : <Files size={13} />}
          <span>Create combined invoice</span>
        </button>
      </div>
    </div>
  );
}

function CreateInvoice({
  orderId,
  amount,
  initialBilling,
  onCreated,
}: {
  orderId: string;
  amount: number;
  initialBilling: BillingDetails;
  onCreated: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [billing, setBilling] = useState(initialBilling);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    const invalid = validateBillingDetails(billing);
    if (invalid) {
      setError(invalid);
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/orders/${orderId}/invoice`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(billing),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      await onCreated();
    } catch (err) {
      setError((err instanceof Error && err.message) || "Could not create the invoice.");
    } finally {
      setCreating(false);
    }
  };

  const button = BUTTON;

  if (!open) {
    return (
      <div className="flex items-center justify-between gap-3">
        <p className="text-[11px] text-[var(--muted-foreground)]">No tax invoice yet</p>
        <button type="button" onClick={() => setOpen(true)} className={button}>
          <FilePlus2 size={13} />
          <span>Create invoice</span>
        </button>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <BillingFields
        value={billing}
        onChange={setBilling}
        disabled={creating}
        locationLabel="Customer is outside Karnataka"
      />
      <p className="text-[11px] text-[var(--muted-foreground)]">
        Priced like checkout: the {formatRupees(amount)} paid is the price, plus {formatRupees(DELIVERY_CHARGE)} delivery
        (not on renewals) and {GST_PERCENT}% GST. The invoice gets today&apos;s date and the next invoice number, and
        can&apos;t be changed afterwards. It is not emailed until you send it.
      </p>
      {error && <p className="text-[11px] text-red-600 dark:text-red-400">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => setOpen(false)} disabled={creating} className={button}>
          Cancel
        </button>
        <button type="button" onClick={create} disabled={creating} className={button}>
          {creating ? <Loader2 size={13} className="animate-spin" /> : <FilePlus2 size={13} />}
          <span>Create invoice</span>
        </button>
      </div>
    </div>
  );
}

function BillHeading({ bill }: { bill: CompanyBill }) {
  const date = new Date(bill.paidAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="font-semibold text-[var(--foreground)]">{bill.label}</p>
        <p className="text-[11px] text-[var(--muted-foreground)]">{date}</p>
        {bill.details.map((detail, i) => (
          <p key={i} className="text-[11px] text-[var(--muted-foreground)]">
            {detail}
          </p>
        ))}
      </div>
      <span className="shrink-0 font-mono font-semibold text-[var(--foreground)]">{formatRupees(bill.amount)}</span>
    </div>
  );
}
