"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { FilePlus2, Loader2 } from "lucide-react";
import type { CompanyBill } from "@/app/api/admin/companies/[id]/invoices/route";
import { InvoicePanel } from "@/admin/shared/ui/InvoicePanel";
import { BillingFields } from "@/components/checkout-billing";
import { formatRupees, validateBillingDetails, type BillingDetails } from "@/lib/billing/gst";

/** The company's bills, each with download and email. Old payments can be given an invoice. */
export function CompanyInvoices({ companyId }: { companyId: string }) {
  const [bills, setBills] = useState<CompanyBill[] | null>(null);
  const [billing, setBilling] = useState<BillingDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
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
    load();
    return () => {
      latestLoad.current++;
    };
  }, [load]);

  return (
    <div className="rounded-[5px] border border-[var(--border)] bg-[var(--card)] p-4 space-y-3">
      <div>
        <h4 className="font-headline text-xs font-bold uppercase tracking-wider text-[var(--foreground)]">Invoices</h4>
        <p className="text-[11px] text-[var(--muted-foreground)] mt-0.5">
          Download a tax invoice, or email it to the customer. You can change the address before sending.
        </p>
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
                <BillHeading bill={bill} />
                {bill.createForOrderId && billing ? (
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

  const button =
    "inline-flex items-center gap-1.5 rounded-[5px] border border-[var(--border)] px-3 py-1.5 font-semibold text-[var(--foreground)] hover:bg-[var(--accent)] disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed transition";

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
        The {formatRupees(amount)} paid is treated as including GST. The invoice gets today&apos;s date and the next
        invoice number, and can&apos;t be changed afterwards. It is not emailed until you send it.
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
      </div>
      <span className="shrink-0 font-mono font-semibold text-[var(--foreground)]">{formatRupees(bill.amount)}</span>
    </div>
  );
}
