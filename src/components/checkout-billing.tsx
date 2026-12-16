"use client";

import React from "react";
import {
  GST_PERCENT,
  OTHER_STATES,
  formatRupees,
  type BillingDetails,
  type Quote,
} from "@/lib/billing/gst";

const LABEL = "font-semibold text-[var(--foreground)] text-[11px] font-mono uppercase tracking-wider";
const INPUT =
  "w-full rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-3.5 py-2 text-xs text-[var(--foreground)] outline-none focus:border-[var(--primary)] transition-all";

/** Location (decides CGST + SGST or IGST), where to email the invoice, and optional GSTIN. */
export function BillingFields({
  value,
  onChange,
  disabled,
  locationLabel = "Are you located outside Karnataka?",
}: {
  value: BillingDetails;
  onChange: (value: BillingDetails) => void;
  disabled?: boolean;
  locationLabel?: string;
}) {
  return (
    <div className="rounded-[5px] border border-[var(--border)] bg-[var(--background)] p-3.5 space-y-3 text-xs">
      <label className="flex items-center gap-2.5 cursor-pointer select-none font-medium text-[var(--foreground)]">
        <input
          type="checkbox"
          checked={value.outsideKarnataka}
          disabled={disabled}
          onChange={(e) => onChange({ ...value, outsideKarnataka: e.target.checked })}
          className="h-4 w-4 shrink-0 accent-[var(--primary)]"
        />
        <span>{locationLabel}</span>
      </label>

      {value.outsideKarnataka && (
        <label className="block space-y-1">
          <span className={LABEL}>State</span>
          <select
            value={value.state}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, state: e.target.value })}
            className={INPUT}
          >
            <option value="">Select your state</option>
            {OTHER_STATES.map((state) => (
              <option key={state} value={state}>
                {state}
              </option>
            ))}
          </select>
        </label>
      )}

      <label className="block space-y-1">
        <span className={LABEL}>Email for invoice</span>
        <input
          type="email"
          value={value.email}
          disabled={disabled}
          onChange={(e) => onChange({ ...value, email: e.target.value })}
          className={INPUT}
          placeholder="Your tax invoice is sent here"
        />
      </label>

      <label className="block space-y-1">
        <span className={LABEL}>GSTIN (optional)</span>
        <input
          type="text"
          value={value.gstin}
          disabled={disabled}
          maxLength={15}
          autoCapitalize="characters"
          onChange={(e) => onChange({ ...value, gstin: e.target.value.toUpperCase() })}
          className={`${INPUT} font-mono`}
          placeholder="For a business invoice"
        />
      </label>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 text-[var(--muted-foreground)]">
      <span>{label}</span>
      <span className="font-mono text-[var(--foreground)] shrink-0">{value}</span>
    </div>
  );
}

/** Ref for error boxes: the form is long on phones, and the error sits above the Pay button. */
export function scrollIntoViewOnMount(el: HTMLElement | null) {
  el?.scrollIntoView({ block: "center", behavior: "smooth" });
}

/** Subtotal, delivery, GST and the amount to pay. */
export function PriceBreakdown({ quote, totalLabel = "Total Due" }: { quote: Quote; totalLabel?: string }) {
  return (
    <div className="space-y-1.5 text-xs">
      <Row label="Subtotal" value={formatRupees(quote.subtotal)} />
      {quote.discount > 0 && <Row label="Discount" value={`- ${formatRupees(quote.discount)}`} />}
      {quote.delivery > 0 && <Row label="Delivery charge" value={formatRupees(quote.delivery)} />}
      {quote.interState ? (
        <Row label={`IGST (${GST_PERCENT}%)`} value={formatRupees(quote.igst)} />
      ) : (
        <>
          <Row label={`CGST (${GST_PERCENT / 2}%)`} value={formatRupees(quote.cgst)} />
          <Row label={`SGST (${GST_PERCENT / 2}%)`} value={formatRupees(quote.sgst)} />
        </>
      )}
      <div className="flex items-center justify-between gap-3 border-t border-[var(--border)] pt-2">
        <span className="font-semibold text-sm text-[var(--foreground)]">{totalLabel}</span>
        <span className="font-headline text-xl font-bold text-[var(--foreground)]">{formatRupees(quote.total)}</span>
      </div>
    </div>
  );
}
