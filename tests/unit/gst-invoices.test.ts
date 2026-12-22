import test from "node:test";
import assert from "node:assert/strict";
import {
  buildOldOrderQuote,
  buildQuote,
  formatRupees,
  initialBillingDetails,
  orderLines,
  validateBillingDetails,
} from "../../src/lib/billing/gst";
import { amountInWords } from "../../src/lib/invoices/amount-in-words";
import { buildInvoiceBuyer, type InvoiceRecord } from "../../src/lib/invoices/service";
import { INVOICE_COMPANY } from "../../src/lib/invoices/company";
import { renderInvoicePdf } from "../../src/lib/invoices/render-invoice";

test("inside Karnataka: ₹55 delivery, then CGST 9% + SGST 9%", () => {
  const q = buildQuote({
    orderType: "primary_card_addon",
    lines: orderLines.primaryCards(1, 500),
    outsideKarnataka: false,
  });
  assert.equal(q.delivery, 55);
  assert.equal(q.taxable, 555);
  assert.deepEqual([q.cgst, q.sgst, q.igst], [49.95, 49.95, 0]);
  assert.equal(q.total, 654.9);
});

test("outside Karnataka: the same total, charged as IGST 18%", () => {
  const q = buildQuote({
    orderType: "team_card_addon",
    lines: orderLines.teamCards(
      [
        { name: "Ravi", quantity: 2 },
        { name: "Asha", quantity: 1 },
      ],
      500
    ),
    outsideKarnataka: true,
  });
  assert.equal(q.lines[0].quantity, 3);
  assert.equal(q.taxable, 1555);
  assert.deepEqual([q.cgst, q.sgst, q.igst], [0, 0, 279.9]);
  assert.equal(q.total, 1834.9);
});

test("discount comes off before GST, and renewals have no delivery charge", () => {
  const pro = buildQuote({
    orderType: "pro_initial",
    lines: orderLines.proInitial(1999, 2, 500),
    discount: 200,
    outsideKarnataka: false,
  });
  assert.equal(pro.taxable, 2854);
  assert.equal(pro.total, 3367.72);

  const renewal = buildQuote({
    orderType: "renewal",
    lines: orderLines.renewal(6, 1499),
    outsideKarnataka: false,
  });
  assert.equal(renewal.delivery, 0);
  assert.equal(renewal.total, 10612.92);
});

test("old payments: priced like checkout, the amount paid plus delivery and GST", () => {
  const old = { orderType: "pro_initial", cardQuantity: 1, amountPaid: 1999 } as const;
  const igst = buildOldOrderQuote({ ...old, outsideKarnataka: true });
  assert.deepEqual([igst.subtotal, igst.delivery, igst.taxable, igst.igst, igst.total], [1999, 55, 2054, 369.72, 2423.72]);
  assert.equal(igst.roundOff, undefined);

  const team = buildOldOrderQuote({ orderType: "team_addon", cardQuantity: 2, amountPaid: 3998, outsideKarnataka: false });
  assert.deepEqual([team.lines[0].quantity, team.lines[0].rate, team.lines[0].amount], [2, 1999, 3998]);
  assert.deepEqual([team.cgst, team.sgst, team.total], [364.77, 364.77, 4782.54]);

  // Another order on the same invoice carries the delivery; renewals never ship.
  assert.equal(buildOldOrderQuote({ ...old, outsideKarnataka: false, delivery: false }).delivery, 0);
  assert.equal(buildOldOrderQuote({ ...old, orderType: "renewal", outsideKarnataka: false }).delivery, 0);

  // Uneven splits still add up to the amount paid.
  const uneven = buildOldOrderQuote({ orderType: "team_addon", cardQuantity: 3, amountPaid: 1000, outsideKarnataka: false });
  assert.equal(uneven.subtotal, 1000);
});

test("billing details: state is required outside Karnataka and the GSTIN must match it", () => {
  const inside = { outsideKarnataka: false, state: "", gstin: "", email: "a@example.com" };
  assert.equal(validateBillingDetails(inside), null);
  assert.ok(validateBillingDetails({ ...inside, email: "not-an-email" }));
  assert.ok(validateBillingDetails({ ...inside, outsideKarnataka: true }));
  assert.ok(validateBillingDetails({ ...inside, outsideKarnataka: true, state: "Karnataka" }));
  assert.equal(validateBillingDetails({ ...inside, gstin: INVOICE_COMPANY.gstin }), null);
  assert.ok(validateBillingDetails({ ...inside, gstin: "12345" }));
  assert.ok(validateBillingDetails({ ...inside, outsideKarnataka: true, state: "Kerala", gstin: INVOICE_COMPANY.gstin }));
});

test("the profile GST number preselects the state, and an invalid one is ignored", () => {
  assert.deepEqual(initialBillingDetails({ gst_number: "27abcde1234f1z5", email: "a@example.com" }), {
    outsideKarnataka: true,
    state: "Maharashtra",
    gstin: "27ABCDE1234F1Z5",
    email: "a@example.com",
  });
  assert.deepEqual(initialBillingDetails({ gst_number: "not a gstin" }), {
    outsideKarnataka: false,
    state: "",
    gstin: "",
    email: "",
  });
});

test("amount in words uses lakh / crore and paise", () => {
  assert.equal(amountInWords(41890), "INR Forty One Thousand Eight Hundred Ninety Only");
  assert.equal(amountInWords(660.8), "INR Six Hundred Sixty and Eighty paise Only");
  assert.equal(amountInWords(12500000), "INR One Crore Twenty Five Lakh Only");
  assert.equal(formatRupees(660.8), "₹660.80");
  assert.equal(formatRupees(1999), "₹1,999");
});

test("invoice buyer: checkout address wins, and is not mixed with the profile's city", () => {
  const profile = { business_name: "Acme", owner_name: "Asha", address: "Old Road", city: "Udupi", pincode: "576101" };
  const typed = buildInvoiceBuyer({ profile, shipping: { street: "New Road" }, state: "Kerala", gstin: "", email: "" });
  assert.deepEqual([typed.address, typed.city, typed.stateCode], ["New Road", "", "32"]);
  const fallback = buildInvoiceBuyer({ profile, shipping: {}, state: "Karnataka", gstin: "", email: "" });
  assert.deepEqual([fallback.name, fallback.address, fallback.city], ["Acme", "Old Road", "Udupi"]);
});

test("the invoice PDF renders on one page, and a long order continues on more", async () => {
  const invoice = (members: number): InvoiceRecord => ({
    invoice_number: "NI-2627-12-001",
    order_id: "o",
    profile_id: "p",
    issued_at: "2026-12-15T06:00:00Z",
    data: {
      seller: INVOICE_COMPANY,
      buyer: buildInvoiceBuyer({
        profile: { business_name: "ಕರಾವಳಿ Stores" },
        shipping: { street: "1 Main Road", city: "Mangaluru", pincode: "575001" },
        state: "Karnataka",
        gstin: "",
        email: "a@example.com",
      }),
      quote: buildQuote({
        orderType: "team_card_addon",
        lines: orderLines.teamCards(
          Array.from({ length: members }, (_, i) => ({ name: `Member ${i + 1}`, quantity: 1 })),
          500
        ),
        outsideKarnataka: false,
      }),
      paymentId: "pay_test",
      orderId: "3f2a9c1e-0000-0000-0000-000000000000",
      orderedAt: "2026-12-15T06:00:00Z",
      orderType: "team_card_addon",
      planPeriod: null,
    },
  });
  const pageCount = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length;
  assert.equal(pageCount(await renderInvoicePdf(invoice(3))), 1);
  assert.ok(pageCount(await renderInvoicePdf(invoice(150))) > 1);
});
