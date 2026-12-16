"use client";

import React, { useState } from "react";
import { Download, FileText, Loader2, Mail } from "lucide-react";
import type { InvoiceSummary } from "@/lib/invoices/service";

/** One invoice: view, download, and email it (again, or to another address). */
export function InvoicePanel({ invoice, children }: { invoice: InvoiceSummary; children?: React.ReactNode }) {
  const url = `/api/admin/invoices/${invoice.id}`;
  const [email, setEmail] = useState(invoice.emailTo ?? "");
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState<{ text: string; failed: boolean }>(
    invoice.emailedAt
      ? { text: `Emailed on ${new Date(invoice.emailedAt).toLocaleString("en-IN")}`, failed: false }
      : { text: invoice.emailError ? `Not emailed: ${invoice.emailError}` : "Not emailed yet", failed: Boolean(invoice.emailError) }
  );

  const resend = async () => {
    setSending(true);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not send the email.");
      setStatus({ text: `Emailed to ${email.trim()}`, failed: false });
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : "Could not send the email.", failed: true });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="rounded-[5px] border border-[var(--border)] p-3 space-y-2 text-xs">
      {children}
      <div className="flex items-center justify-between gap-3">
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          title="Open invoice"
          className="flex min-w-0 items-center gap-2 font-mono font-semibold text-[var(--foreground)] hover:underline"
        >
          <FileText size={13} className="shrink-0 text-[var(--muted-foreground)]" />
          <span className="truncate">{invoice.number}</span>
        </a>
        <a
          href={`${url}?download=1`}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-[5px] border border-[var(--border)] px-3 py-1.5 font-semibold text-[var(--foreground)] hover:bg-[var(--accent)] transition"
        >
          <Download size={13} />
          <span>Download</span>
        </a>
      </div>
      <p
        className={`text-[11px] break-words ${
          status.failed ? "text-red-600 dark:text-red-400" : "text-[var(--muted-foreground)]"
        }`}
      >
        {status.text}
      </p>
      <div className="flex items-center gap-2">
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-label="Invoice email address"
          placeholder="customer@example.com"
          className="min-w-0 flex-1 rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 outline-none focus:border-[var(--primary)]"
        />
        <button
          type="button"
          onClick={resend}
          disabled={sending || !email.trim()}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-[5px] border border-[var(--border)] px-3 py-1.5 font-semibold text-[var(--foreground)] hover:bg-[var(--accent)] disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed transition"
        >
          {sending ? <Loader2 size={13} className="animate-spin" /> : <Mail size={13} />}
          <span>Email invoice</span>
        </button>
      </div>
    </div>
  );
}
