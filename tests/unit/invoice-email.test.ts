import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { buildQuote, orderLines, planDaysLabel, planPeriodFor } from "../../src/lib/billing/gst";
import { INVOICE_COMPANY } from "../../src/lib/invoices/company";
import { buildInvoiceEmail } from "../../src/lib/invoices/email-template";
import {
  emailInvoiceForOrder,
  resendInvoice,
  sendPendingInvoiceEmails,
} from "../../src/lib/invoices/email";
import { buildInvoiceBuyer } from "../../src/lib/invoices/service";

function makeInvoice(overrides: Record<string, unknown> = {}): any {
  return {
    id: "i1",
    invoice_number: "NI-2627-12-001",
    order_id: "o1",
    profile_id: "p1",
    issued_at: "2026-12-15T06:00:00Z",
    email_to: "buyer@example.com",
    emailed_at: null,
    email_attempts: 0,
    email_claimed_at: null,
    email_error: null,
    auto_email: true,
    data: {
      seller: INVOICE_COMPANY,
      buyer: buildInvoiceBuyer({
        profile: { business_name: "A & <b>B</b>" },
        shipping: {},
        state: "Karnataka",
        gstin: "",
        email: "buyer@example.com",
      }),
      quote: buildQuote({
        orderType: "primary_card_addon",
        lines: orderLines.primaryCards(1, 500),
        outsideKarnataka: false,
      }),
      paymentId: "pay_1",
      orderId: "o1",
      orderedAt: "2026-12-15T06:00:00Z",
      orderType: "primary_card_addon",
      planPeriod: null,
    },
    ...overrides,
  };
}

/** Just enough of the Supabase client for the invoices table. Rows are copied, as over the network. */
function mockAdmin(invoices: any[]) {
  const notifications: any[] = [];
  const from = (table: string): any => {
    if (table !== "invoices") {
      // staff_notifications: insert (upsert) and the auto-resolve update by dedupe key.
      const nFilters: ((r: any) => boolean)[] = [];
      let nPatch: any = null;
      const n: any = {
        upsert: async (row: any) => void notifications.push({ ...row, resolved_at: null }),
        update: (p: any) => ((nPatch = p), n),
        in: (k: string, v: any[]) => (nFilters.push((r) => v.includes(r[k])), n),
        eq: (k: string, v: any) => (nFilters.push((r) => r[k] === v), n),
        is: (k: string, v: any) => (nFilters.push((r) => r[k] === v), n),
        then: (resolve: any) => {
          notifications.filter((r) => nFilters.every((f) => f(r))).forEach((r) => Object.assign(r, nPatch));
          return resolve({ data: null, error: null });
        },
      };
      return n;
    }
    const filters: ((r: any) => boolean)[] = [];
    let patch: any = null;
    let single = false;
    const api: any = {
      select: () => api,
      update: (p: any) => ((patch = p), api),
      eq: (k: string, v: any) => (filters.push((r) => r[k] === v), api),
      is: (k: string, v: any) => (filters.push((r) => r[k] === v), api),
      lt: (k: string, v: any) => (filters.push((r) => r[k] < v), api),
      order: () => api,
      limit: () => api,
      maybeSingle: () => ((single = true), api),
      then: (resolve: any, reject: any) =>
        Promise.resolve()
          .then(() => {
            const rows = invoices.filter((r) => filters.every((f) => f(r)));
            if (patch) rows.forEach((r) => Object.assign(r, patch));
            const copies = rows.map((r) => ({ ...r }));
            return { data: single ? copies[0] ?? null : copies, error: null };
          })
          .then(resolve, reject),
    };
    return api;
  };
  return { client: { from } as any, notifications };
}

const realFetch = globalThis.fetch;
const realKey = process.env.RESEND_API_KEY;
let sent: { key: string; body: any }[] = [];
let resendStatus = 200;

beforeEach(() => {
  sent = [];
  resendStatus = 200;
  process.env.RESEND_API_KEY = "re_test";
  globalThis.fetch = (async (_url: string, init: any) => {
    sent.push({ key: init.headers["Idempotency-Key"], body: JSON.parse(init.body) });
    return Response.json(resendStatus === 200 ? { id: "x" } : { message: "domain is not verified" }, {
      status: resendStatus,
    });
  }) as any;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  if (realKey === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = realKey;
});

test("emails the PDF from billing@nammainfo.in, once, even when checkout and webhook overlap", async () => {
  const invoice = makeInvoice();
  const { client } = mockAdmin([invoice]);
  await Promise.all([emailInvoiceForOrder(client, "o1"), emailInvoiceForOrder(client, "o1")]);
  await emailInvoiceForOrder(client, "o1");

  assert.equal(sent.length, 1);
  const { body } = sent[0];
  assert.match(body.from, /<billing@nammainfo\.in>/);
  assert.deepEqual(body.to, ["buyer@example.com"]);
  assert.equal(body.attachments[0].filename, "NI-2627-12-001.pdf");
  assert.equal(Buffer.from(body.attachments[0].content, "base64").subarray(0, 5).toString(), "%PDF-");
  assert.ok(invoice.emailed_at);
});

test("a failed email is recorded, reported to admins, and retried with identical content", async () => {
  const invoice = makeInvoice();
  const { client, notifications } = mockAdmin([invoice]);
  resendStatus = 403;
  await emailInvoiceForOrder(client, "o1");
  assert.equal(invoice.emailed_at, null);
  assert.match(invoice.email_error, /domain is not verified/);
  assert.equal(notifications.length, 1);

  resendStatus = 200;
  await new Promise((r) => setTimeout(r, 1100)); // the PDF must not depend on the current time
  assert.deepEqual(await sendPendingInvoiceEmails(client), { sent: 1, failed: 0 });
  assert.equal(invoice.email_error, null);
  assert.deepEqual(sent[1], sent[0]);
  // Sent on retry: the "Invoice not emailed" action item closes itself.
  assert.ok(notifications[0].resolved_at);
  assert.equal(notifications[0].resolved_by_name, "System");
});

test("without an API key nothing is lost: the attempt is not counted", async () => {
  delete process.env.RESEND_API_KEY;
  const invoice = makeInvoice();
  const { client } = mockAdmin([invoice]);
  await emailInvoiceForOrder(client, "o1");
  assert.equal(invoice.email_attempts, 0);
  assert.match(invoice.email_error, /RESEND_API_KEY/);
});

test("the daily retry gives up after 5 attempts", async () => {
  const { client } = mockAdmin([makeInvoice({ email_attempts: 5 })]);
  assert.deepEqual(await sendPendingInvoiceEmails(client), { sent: 0, failed: 0 });
});

test("admins can send a delivered invoice again, to another address", async () => {
  const invoice = makeInvoice({ emailed_at: "2026-12-15T06:01:00Z", email_attempts: 1 });
  const { client } = mockAdmin([invoice]);
  assert.deepEqual(await resendInvoice(client, "i1", "accounts@example.com"), { ok: true });
  assert.deepEqual(await resendInvoice(client, "i1", "accounts@example.com"), { ok: true });
  assert.deepEqual(sent[0].body.to, ["accounts@example.com"]);
  assert.notEqual(sent[0].key, sent[1].key);
});

test("invoices created by an admin for old payments are never emailed automatically", async () => {
  const { client } = mockAdmin([makeInvoice({ auto_email: false })]);
  await emailInvoiceForOrder(client, "o1");
  await sendPendingInvoiceEmails(client);
  assert.equal(sent.length, 0);
  assert.deepEqual(await resendInvoice(client, "i1", "buyer@example.com"), { ok: true });
  assert.equal(sent.length, 1);
});

test("customer names are escaped in the email", () => {
  const { html } = buildInvoiceEmail(makeInvoice());
  assert.ok(html.includes("A &amp; &lt;b&gt;B&lt;/b&gt;"));
});

test("plan dates: Pro from payment, renewals from the current end, cards follow the primary plan", () => {
  const paid = "2026-12-15T06:00:00.000Z";
  const plan = { planStartedAt: "2026-06-01T06:00:00.000Z", planExpiresAt: "2027-06-01T06:00:00.000Z" };
  assert.deepEqual(planPeriodFor("pro_initial", paid, {}), { from: paid, to: "2027-12-15T06:00:00.000Z", trialDays: 0 });
  // Upgrading with 77 trial days left: both checkout routes give 365 + 77 days.
  const trial = { planStartedAt: "2026-11-22T06:00:00.000Z", planExpiresAt: "2027-03-02T06:00:00.000Z", planIsTrial: true };
  for (const type of ["pro_initial", "renewal"] as const) {
    assert.deepEqual(planPeriodFor(type, paid, trial), { from: paid, to: "2028-03-01T06:00:00.000Z", trialDays: 77 });
  }
  assert.equal(planDaysLabel(77), "365 days + 77 free trial days = 442 days");
  // Cards bought at any time in that long first plan show its full dates.
  for (const boughtAt of ["2027-01-05T06:00:00.000Z", "2027-06-05T06:00:00.000Z"]) {
    assert.deepEqual(planPeriodFor("team_addon", boughtAt, { planStartedAt: paid, planExpiresAt: "2028-03-01T06:00:00.000Z" }), {
      from: paid,
      to: "2028-03-01T06:00:00.000Z",
    });
  }
  assert.deepEqual(planPeriodFor("renewal", paid, plan), {
    from: "2027-06-01T06:00:00.000Z",
    to: "2028-05-31T06:00:00.000Z",
  });
  // Already expired: the new year starts on the day of payment.
  assert.equal(planPeriodFor("renewal", paid, { planExpiresAt: "2026-11-01T06:00:00.000Z" })?.from, paid);
  // An old renewal, where the previous end date was never saved.
  assert.equal(planPeriodFor("renewal", paid, {}), null);

  for (const type of ["team_addon", "team_card_addon", "primary_card_addon"] as const) {
    assert.deepEqual(planPeriodFor(type, paid, plan), { from: plan.planStartedAt, to: plan.planExpiresAt });
    // Renewed plans keep their first start date; show the current year, not all of them.
    assert.deepEqual(planPeriodFor(type, paid, { ...plan, planStartedAt: "2024-06-01T06:00:00.000Z" }), {
      from: "2026-06-01T06:00:00.000Z",
      to: plan.planExpiresAt,
    });
    assert.equal(planPeriodFor(type, paid, { planStartedAt: paid, planExpiresAt: null }), null);
  }
});

test("the email says what was bought and for which dates", () => {
  const invoice = makeInvoice();
  invoice.data.orderType = "renewal";
  invoice.data.planPeriod = { from: "2027-01-10T06:00:00Z", to: "2028-01-10T06:00:00Z" };
  const { subject, html, text } = buildInvoiceEmail(invoice);
  assert.match(subject, /active until 10 Jan 2028/);
  for (const body of [html, text]) {
    assert.ok(body.includes("10 Jan 2027") && body.includes("10 Jan 2028"));
    assert.ok(body.includes("₹654.90"));
  }
  // An old bill sent by an admin must not read like a new purchase.
  invoice.data.autoEmail = false;
  assert.match(buildInvoiceEmail(invoice).text, /invoice for your payment on 15 Dec 2026/);
});
