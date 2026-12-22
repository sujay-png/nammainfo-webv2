import type { SupabaseClient } from "@supabase/supabase-js";
import { createStaffNotification } from "@/lib/fulfillment/service";
import {
  autoResolveActionItemsByDedupeKeys,
  invoiceEmailDedupeKey,
  INVOICE_EMAIL_NOT_CONFIGURED_KEY,
} from "@/lib/fulfillment/action-item-resolution";
import { buildInvoiceEmail } from "./email-template";
import { renderInvoicePdf } from "./render-invoice";
import type { InvoiceRecord } from "./service";

/**
 * Emails tax invoices through Resend (https://resend.com). SERVER ONLY.
 *
 * Sent right after payment; whatever fails is retried by the daily cron
 * (/api/cron/invoice-emails) and can be resent from the admin order screen.
 * Needs RESEND_API_KEY, and nammainfo.in verified as a domain in Resend.
 */

const FROM = "nammainfo.in Billing <billing@nammainfo.in>";
const MAX_ATTEMPTS = 5;
/** Another request is probably still sending this invoice. */
const CLAIM_MS = 2 * 60 * 1000;

const COLUMNS =
  "id, invoice_number, order_id, profile_id, issued_at, data, email_to, emailed_at, email_attempts, email_claimed_at";

interface EmailableInvoice extends InvoiceRecord {
  id: string;
  email_to: string | null;
  emailed_at: string | null;
  email_attempts: number;
  email_claimed_at: string | null;
}

export type SendResult = { ok: true; skipped?: boolean } | { ok: false; error: string };

async function postToResend(
  apiKey: string,
  invoice: InvoiceRecord,
  to: string,
  idempotencyKey: string
): Promise<void> {
  const pdf = await renderInvoicePdf(invoice);
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      // Resend delivers one email per key (kept 24 hours), even if our request is repeated.
      // Keys use the invoice id, not its number: a deleted invoice's number can be issued again.
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify({
      from: FROM,
      to: [to],
      ...buildInvoiceEmail(invoice),
      attachments: [{ filename: `${invoice.invoice_number}.pdf`, content: pdf.toString("base64") }],
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(`Resend ${res.status}: ${body?.message || res.statusText}`);
  }
}

/** Sends one invoice. `resend` sends it again even if it was already delivered. */
async function sendInvoice(
  admin: SupabaseClient,
  invoice: EmailableInvoice,
  resend = false
): Promise<SendResult> {
  if (!resend) {
    const claimedAt = invoice.email_claimed_at ? new Date(invoice.email_claimed_at).getTime() : 0;
    if (invoice.emailed_at || Date.now() - claimedAt < CLAIM_MS) return { ok: true, skipped: true };
  }

  const apiKey = process.env.RESEND_API_KEY;
  let error: string | null = null;
  if (!apiKey) {
    // Not counted as an attempt: the cron sends these once the key is added.
    error = "RESEND_API_KEY is not set on the server.";
  } else if (!invoice.email_to) {
    error = "This invoice has no email address.";
  } else {
    // Matching on the old count lets only one of two simultaneous requests through.
    const { data: claimed, error: claimErr } = await admin
      .from("invoices")
      .update({ email_attempts: invoice.email_attempts + 1, email_claimed_at: new Date().toISOString() })
      .eq("id", invoice.id)
      .eq("email_attempts", invoice.email_attempts)
      .select("id");
    if (claimErr) return { ok: false, error: claimErr.message };
    if (!claimed?.length) return { ok: true, skipped: true };

    try {
      await postToResend(
        apiKey,
        invoice,
        invoice.email_to,
        resend
          ? `invoice-resend/${invoice.id}/${invoice.email_attempts + 1}`
          : `invoice/${invoice.id}`
      );
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not send the email.";
    }
  }

  const { error: saveErr } = await admin
    .from("invoices")
    .update(
      error
        ? { email_error: error, email_claimed_at: null }
        : { emailed_at: new Date().toISOString(), email_error: null, email_claimed_at: null }
    )
    .eq("id", invoice.id);
  if (saveErr) console.error(`[invoices] could not save the email status of ${invoice.invoice_number}:`, saveErr.message);
  if (!error) {
    // Sent after all: close the "Invoice not emailed" item, and the "not configured" one now the key works.
    await autoResolveActionItemsByDedupeKeys(admin, [
      invoiceEmailDedupeKey(invoice.id),
      INVOICE_EMAIL_NOT_CONFIGURED_KEY,
    ]);
    return { ok: true };
  }

  console.error(`[invoices] ${invoice.invoice_number} was not emailed:`, error);
  if (!resend) {
    await createStaffNotification(admin, {
      recipientRole: "admin",
      eventType: "invoice_email_failed",
      severity: "action_required",
      title: `Invoice not emailed: ${invoice.invoice_number}`,
      message: `${error} It is retried daily, or resend it from the order.`,
      entityType: "order",
      entityId: invoice.order_id,
      profileId: invoice.profile_id,
      dedupeKey: apiKey ? invoiceEmailDedupeKey(invoice.id) : INVOICE_EMAIL_NOT_CONFIGURED_KEY,
    });
  }
  return { ok: false, error };
}

/** Emails the invoice of a paid order. Never throws: the payment is already applied. */
export async function emailInvoiceForOrder(admin: SupabaseClient, orderId: string): Promise<void> {
  try {
    const { data, error } = await admin.from("invoices").select(COLUMNS).eq("order_id", orderId)
      .eq("auto_email", true)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (data) await sendInvoice(admin, data as EmailableInvoice);
  } catch (err) {
    console.error(`[invoices] could not email the invoice for order ${orderId}:`, err);
  }
}

/** Admin "resend", optionally to a corrected address. */
export async function resendInvoice(
  admin: SupabaseClient,
  invoiceId: string,
  emailTo: string
): Promise<SendResult> {
  const { data, error } = await admin
    .from("invoices")
    .update({ email_to: emailTo })
    .eq("id", invoiceId)
    .select(COLUMNS)
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "Invoice not found." };
  return sendInvoice(admin, data as EmailableInvoice, true);
}

/** Daily retry of invoices that have not gone out. One at a time, within Resend's rate limit. */
export async function sendPendingInvoiceEmails(admin: SupabaseClient): Promise<{ sent: number; failed: number }> {
  const { data, error } = await admin
    .from("invoices")
    .select(COLUMNS)
    .eq("auto_email", true)
    .is("emailed_at", null)
    .lt("email_attempts", MAX_ATTEMPTS)
    .order("issued_at", { ascending: true })
    .limit(30);
  if (error) throw new Error(error.message);

  let sent = 0;
  let failed = 0;
  for (const invoice of (data ?? []) as EmailableInvoice[]) {
    const result = await sendInvoice(admin, invoice);
    if (!result.ok) failed++;
    else if (!result.skipped) sent++;
  }
  return { sent, failed };
}
