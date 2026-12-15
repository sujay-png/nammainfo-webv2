import { GST_PERCENT, formatRupees, planDaysLabel } from "@/lib/billing/gst";
import type { InvoiceData, InvoiceRecord } from "./service";

/**
 * The invoice email. Same look as supabase/templates/reset-password.html.
 * Must not depend on the current time: Resend only recognises a repeated
 * send if its content is identical (see email.ts).
 */

const SITE = "https://nammainfo.in";
const FONT = "font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;";

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** "15 Dec 2026", in Indian time. */
function formatDay(iso: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("day")} ${get("month").slice(0, 3)} ${get("year")}`;
}

interface Copy {
  heading: string;
  /** A line break starts a new line in the email. */
  intro: string;
  periodTitle: string;
  button: { label: string; url: string };
}

function copyFor(data: InvoiceData): Copy {
  const orders = { label: "Track your card", url: `${SITE}/dashboard/orders` };
  const home = { label: "Open your dashboard", url: `${SITE}/dashboard/home` };

  // Sent by an admin for an old payment: nothing has just happened.
  if (data.autoEmail === false) {
    return {
      heading: "Your tax invoice",
      intro: `Here is the tax invoice for your payment on ${formatDay(data.orderedAt)}. The PDF is attached.`,
      periodTitle: "Plan period",
      button: home,
    };
  }

  switch (data.orderType) {
    case "pro_initial":
      return {
        heading: "Your nammainfo.in membership is active",
        intro:
          "Thank you for choosing nammainfo.in\nWe have received your payment and will now prepare your NFC card. Your tax invoice is attached.",
        periodTitle: "Your plan",
        button: orders,
      };
    case "renewal":
      if (data.planPeriod?.trialDays !== undefined) {
        return {
          heading: "Your nammainfo.in membership is active",
          intro:
            "Thank you for choosing nammainfo.in\nWe have received your payment, and your card and public page stay live without a break. Your tax invoice is attached.",
          periodTitle: "Your plan",
          button: home,
        };
      }
      return {
        heading: data.planPeriod
          ? `Your nammainfo.in membership is active until ${formatDay(data.planPeriod.to)}`
          : "Your nammainfo.in membership is confirmed",
        intro:
          "Thank you for staying with nammainfo.in\nWe have received your payment, and your card and public page stay live without a break. Your tax invoice is attached.",
        periodTitle: "This payment covers",
        button: home,
      };
    case "team_addon":
      return {
        heading: "Your team cards are confirmed",
        intro:
          "Thank you for your order\nAdd your team members or branches from your dashboard, and we will prepare their cards. Your tax invoice is attached.",
        periodTitle: "Your plan (team cards follow the same dates)",
        button: { label: "Add team members", url: `${SITE}/dashboard/team` },
      };
    default:
      return {
        heading: "Your card order is confirmed",
        intro:
          "Thank you for your order\nWe have received your payment and will now prepare your additional cards. Your tax invoice is attached.",
        periodTitle: "Your plan",
        button: orders,
      };
  }
}

export function buildInvoiceEmail(invoice: InvoiceRecord): { subject: string; html: string; text: string } {
  const { data } = invoice;
  const { buyer, quote, paymentId, planPeriod } = data;
  const copy = copyFor(data);
  const name = buyer.contactName || buyer.name;

  // Only for payments that buy a year; cards bought mid-plan just show the plan's dates.
  const buysAYear = data.orderType === "pro_initial" || data.orderType === "renewal";
  const planDays = planPeriod && buysAYear ? planDaysLabel(planPeriod.trialDays ?? 0) : null;

  const items = quote.lines.map((l) => ({
    label: l.quantity > 1 ? `${l.description} × ${l.quantity}` : l.description,
    details: l.details ?? [],
    value: formatRupees(l.amount),
  }));
  const charges: [string, string][] = [];
  if (quote.discount > 0) charges.push(["Discount", `- ${formatRupees(quote.discount)}`]);
  if (quote.delivery > 0) charges.push(["Delivery charge", formatRupees(quote.delivery)]);
  if (quote.interState) {
    charges.push([`IGST (${GST_PERCENT}%)`, formatRupees(quote.igst)]);
  } else {
    charges.push([`CGST (${GST_PERCENT / 2}%)`, formatRupees(quote.cgst)]);
    charges.push([`SGST (${GST_PERCENT / 2}%)`, formatRupees(quote.sgst)]);
  }
  if (quote.roundOff) charges.push(["Round off", formatRupees(quote.roundOff)]);

  const facts: [string, string][] = [
    ["Invoice number", invoice.invoice_number],
    ["Paid on", formatDay(data.orderedAt)],
  ];
  if (paymentId) facts.push(["Payment reference", paymentId]);

  const text = [
    copy.heading,
    "",
    `Hello ${name},`,
    "",
    copy.intro,
    "",
    ...(planPeriod ? [`${copy.periodTitle}: ${formatDay(planPeriod.from)} to ${formatDay(planPeriod.to)}${planDays ? ` (${planDays})` : ""}`, ""] : []),
    ...items.flatMap((i) => [`${i.label}: ${i.value}`, ...i.details.map((d) => `  ${d}`)]),
    ...charges.map(([label, value]) => `${label}: ${value}`),
    `Total paid: ${formatRupees(quote.total)}`,
    "",
    ...facts.map(([label, value]) => `${label}: ${value}`),
    "",
    `${copy.button.label}: ${copy.button.url}`,
    "",
    "Questions about this invoice? Reply to this email.",
    "nammainfo.in",
  ].join("\n");

  const row = (label: string, value: string, style: string) =>
    `<tr>
                  <td style="${style}">${label}</td>
                  <td align="right" valign="top" style="${style} padding-left:16px; white-space:nowrap;">${value}</td>
                </tr>`;
  const muted = "padding:6px 0 0 0; font-size:13px; line-height:20px; color:#737373;";
  const table = (margin: string, body: string) =>
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:${margin};">
                ${body}
              </table>`;

  const period = planPeriod
    ? `<!-- Plan dates -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px 0; background-color:#F5F5F5; border-radius:5px;">
                <tr>
                  <td colspan="2" style="padding:14px 16px 0 16px; font-size:13px; line-height:20px; color:#737373;">${copy.periodTitle}</td>
                </tr>
                <tr>
                  <td width="50%" style="padding:6px 8px 14px 16px; font-size:12px; line-height:18px; color:#737373;">From<br>
                    <strong style="font-size:15px; line-height:22px; font-weight:600; color:#0A0A0A; white-space:nowrap;">${formatDay(planPeriod.from)}</strong></td>
                  <td width="50%" style="padding:6px 16px 14px 8px; font-size:12px; line-height:18px; color:#737373;">To<br>
                    <strong style="font-size:15px; line-height:22px; font-weight:600; color:#0A0A0A; white-space:nowrap;">${formatDay(planPeriod.to)}</strong></td>
                </tr>
                ${
                  planDays
                    ? `<tr>
                  <td colspan="2" style="padding:0 16px 14px 16px; font-size:13px; line-height:20px; color:#404040;">${planDays}</td>
                </tr>`
                    : ""
                }
              </table>`
    : "";

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="supported-color-schemes" content="light">
  <title>${escapeHtml(copy.heading)}</title>
</head>
<body style="margin:0; padding:0; background-color:#F5F5F5; -webkit-text-size-adjust:100%;">
  <!-- Preheader (inbox preview text) -->
  <div style="display:none; max-height:0; overflow:hidden; opacity:0; color:#F5F5F5;">
    Payment of ${formatRupees(quote.total)} received. Tax invoice ${escapeHtml(invoice.invoice_number)} is attached.
  </div>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#F5F5F5;">
    <tr>
      <td align="center" style="padding:40px 16px;">

        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px;">
          <!-- Card -->
          <tr>
            <td style="background-color:#FFFFFF; border:1px solid #E5E5E5; border-radius:5px; padding:28px 28px 32px 28px; ${FONT}">

              <!-- Logo -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="center" style="padding:0 0 20px 0; border-bottom:1px solid #E5E5E5;">
                    <a href="${SITE}" style="text-decoration:none; color:#0A0A0A;">
                      <img src="${SITE}/icons/icon-192.png" width="72" height="72" alt="nammainfo.in" style="display:block; margin:0 auto; border:0; ${FONT} font-size:16px; font-weight:600; line-height:20px; color:#0A0A0A; text-decoration:none;">
                    </a>
                  </td>
                </tr>
              </table>
              <div style="height:24px; line-height:24px; font-size:0;">&nbsp;</div>

              <h1 style="margin:0 0 12px 0; font-size:22px; line-height:28px; font-weight:600; color:#0A0A0A;">
                ${escapeHtml(copy.heading)}
              </h1>

              <p style="margin:0 0 12px 0; font-size:15px; line-height:24px; color:#404040;">Hello ${escapeHtml(name)},</p>
              <p style="margin:0 0 24px 0; font-size:15px; line-height:24px; color:#404040;">${escapeHtml(copy.intro).replace(/\n/g, "<br>")}</p>

              ${period}

              <!-- What was paid for -->
              ${table(
                "0",
                [
                  ...items.map((i) =>
                    row(
                      `<strong style="font-weight:600;">${escapeHtml(i.label)}</strong>${i.details
                        .map((d) => `<br><span style="font-size:13px; color:#737373;">${escapeHtml(d)}</span>`)
                        .join("")}`,
                      i.value,
                      "padding:0 0 8px 0; font-size:15px; line-height:22px; color:#0A0A0A;"
                    )
                  ),
                  ...charges.map(([label, value]) => row(label, value, muted)),
                ].join("\n                ")
              )}
              ${table(
                "12px 0 24px 0; border-top:1px solid #E5E5E5",
                row(
                  "Total paid",
                  formatRupees(quote.total),
                  "padding:12px 0 0 0; font-size:17px; line-height:24px; font-weight:600; color:#0A0A0A;"
                )
              )}

              <!-- Button -->
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="border-radius:5px; border:1px solid #404040; background-color:#0A0A0A;">
                    <a href="${copy.button.url}"
                       style="display:inline-block; padding:13px 24px; font-size:15px; line-height:20px; font-weight:600; color:#FFFFFF; text-decoration:none; border-radius:5px;">
                      ${copy.button.label}
                    </a>
                  </td>
                </tr>
              </table>

              <!-- Key facts -->
              ${table(
                "28px 0 0 0; border-top:1px solid #E5E5E5; padding-top:10px",
                facts
                  .map(([label, value]) => row(label, `<span style="color:#0A0A0A;">${escapeHtml(value)}</span>`, muted))
                  .join("\n                ")
              )}
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:20px 4px 0 4px; ${FONT} font-size:12px; line-height:18px; color:#737373;">
              Questions about this invoice? Just reply to this email.<br>
              Sent by <a href="${SITE}" style="color:#737373; text-decoration:underline;">nammainfo.in</a>
            </td>
          </tr>
        </table>

      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject: `${copy.heading} (${invoice.invoice_number})`, html, text };
}
