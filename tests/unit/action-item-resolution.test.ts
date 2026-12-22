import test from "node:test";
import assert from "node:assert/strict";
import {
  AUTO_RESOLVED_BY_NAME,
  autoResolveActionItems,
  emptyActionItemFacts,
  isActionItemFulfilled,
  type OpenActionItem,
} from "../../src/lib/fulfillment/action-item-resolution";

const RAISED = "2026-12-01T10:00:00.000Z";
const BEFORE = "2026-12-01T09:00:00.000Z";
const AFTER = "2026-12-01T11:00:00.000Z";

function item(overrides: Partial<OpenActionItem>): OpenActionItem {
  return {
    id: "n1",
    event_type: "affiliate_request_submitted",
    entity_type: "affiliate_request",
    entity_id: "req1",
    profile_id: "u1",
    dedupe_key: null,
    created_at: RAISED,
    ...overrides,
  };
}

test("affiliate request: closes once approved or rejected, stays open while pending", () => {
  const facts = emptyActionItemFacts();
  const it = item({});
  assert.equal(isActionItemFulfilled(it, facts), false, "unknown request stays open");
  facts.affiliateRequestStatus.set("req1", "pending");
  assert.equal(isActionItemFulfilled(it, facts), false);
  facts.affiliateRequestStatus.set("req1", "approved");
  assert.equal(isActionItemFulfilled(it, facts), true);
  facts.affiliateRequestStatus.set("req1", "rejected");
  assert.equal(isActionItemFulfilled(it, facts), true);
});

test("withdrawal, trial and follow-up items close when no longer pending", () => {
  const facts = emptyActionItemFacts();
  const w = item({ event_type: "partner_withdrawal_requested", entity_type: "withdrawal", entity_id: "w1" });
  facts.withdrawalStatus.set("w1", "pending");
  assert.equal(isActionItemFulfilled(w, facts), false);
  facts.withdrawalStatus.set("w1", "transferred");
  assert.equal(isActionItemFulfilled(w, facts), true);

  const t = item({ event_type: "trial_applied", entity_type: "profile", entity_id: "u1" });
  facts.trialStatus.set("u1", "pending_approval");
  assert.equal(isActionItemFulfilled(t, facts), false);
  facts.trialStatus.set("u1", "approved");
  assert.equal(isActionItemFulfilled(t, facts), true);

  const f = item({ event_type: "followup_scheduled", entity_type: "followup", entity_id: "f1" });
  facts.followupStatus.set("f1", "pending");
  assert.equal(isActionItemFulfilled(f, facts), false);
  facts.followupStatus.set("f1", "completed");
  assert.equal(isActionItemFulfilled(f, facts), true);
});

test("payment item closes when the order's card job leaves awaiting_customer or the order moves on", () => {
  const facts = emptyActionItemFacts();
  const p = item({ event_type: "payment_pro_initial", entity_type: "order", entity_id: "o1" });
  facts.orderJobStages.set("o1", ["awaiting_customer"]);
  facts.orderStatus.set("o1", "under_review");
  assert.equal(isActionItemFulfilled(p, facts), false);
  facts.orderJobStages.set("o1", ["sent_to_designer"]);
  assert.equal(isActionItemFulfilled(p, facts), true);

  facts.orderJobStages.set("o1", []);
  facts.orderStatus.set("o1", "on_work");
  assert.equal(isActionItemFulfilled(p, facts), true);
});

test("employee card: closes when its job goes to the designer after submission", () => {
  const facts = emptyActionItemFacts();
  const e = item({ event_type: "employee_card_submitted", entity_type: "employee", entity_id: "e1" });
  const card = {
    employee_id: "e1",
    profile_id: "u1",
    target_type: "employee",
    updated_at: RAISED,
    job_stage: "awaiting_customer",
    job_sent_to_designer_at: null as string | null,
  };
  facts.cardJobItems = [card];
  assert.equal(isActionItemFulfilled(e, facts), false, "job still awaiting");

  // Added to a job that was already with the designer: someone may need to tell them.
  facts.cardJobItems = [{ ...card, job_stage: "sent_to_designer", job_sent_to_designer_at: BEFORE }];
  assert.equal(isActionItemFulfilled(e, facts), false);

  facts.cardJobItems = [{ ...card, job_stage: "sent_to_designer", job_sent_to_designer_at: AFTER }];
  assert.equal(isActionItemFulfilled(e, facts), true);

  facts.cardJobItems = [{ ...card, job_stage: "printed_ready", job_sent_to_designer_at: BEFORE }];
  assert.equal(isActionItemFulfilled(e, facts), true);

  // An old card item from a delivered job, untouched by this submission, does not count.
  facts.cardJobItems = [{ ...card, updated_at: "2026-11-01T00:00:00.000Z", job_stage: "delivered" }];
  assert.equal(isActionItemFulfilled(e, facts), false);
});

test("employee card: closes when the member's own card status moves on after submission", () => {
  const facts = emptyActionItemFacts();
  const e = item({ event_type: "employee_card_submitted", entity_type: "employee", entity_id: "e1" });
  facts.employeeCardProcess.set("e1", { customer_responded_designing: { completed: true, updated_at: BEFORE } });
  assert.equal(isActionItemFulfilled(e, facts), false, "older milestone does not count");
  facts.employeeCardProcess.set("e1", { customer_responded_designing: { completed: true, updated_at: AFTER } });
  assert.equal(isActionItemFulfilled(e, facts), true);
});

test("branch card: every branch card from the submission must have moved on", () => {
  const facts = emptyActionItemFacts();
  const b = item({ event_type: "branch_card_submitted", entity_type: "profile", entity_id: "u1" });
  const base = { profile_id: "u1", target_type: "branch", updated_at: RAISED, job_sent_to_designer_at: AFTER };
  facts.cardJobItems = [
    { ...base, job_stage: "sent_to_designer" },
    { ...base, job_stage: "awaiting_customer" },
  ];
  assert.equal(isActionItemFulfilled(b, facts), false);
  facts.cardJobItems = [
    { ...base, job_stage: "sent_to_designer" },
    { ...base, job_stage: "posted" },
  ];
  assert.equal(isActionItemFulfilled(b, facts), true);
});

test("invoice email items close once that invoice (or any, for 'not configured') is emailed", () => {
  const facts = emptyActionItemFacts();
  const inv = item({ event_type: "invoice_email_failed", entity_type: "order", entity_id: "o1", dedupe_key: "invoice_email_i1" });
  facts.invoiceEmailedAt.set("i1", null);
  assert.equal(isActionItemFulfilled(inv, facts), false);
  facts.invoiceEmailedAt.set("i1", AFTER);
  assert.equal(isActionItemFulfilled(inv, facts), true);

  const notConfigured = item({ event_type: "invoice_email_failed", dedupe_key: "invoice_email_not_configured" });
  facts.latestInvoiceEmailedAt = BEFORE;
  assert.equal(isActionItemFulfilled(notConfigured, facts), false);
  facts.latestInvoiceEmailedAt = AFTER;
  assert.equal(isActionItemFulfilled(notConfigured, facts), true);
});

test("items that need a person stay open", () => {
  const facts = emptyActionItemFacts();
  assert.equal(
    isActionItemFulfilled(item({ event_type: "company_template_uploaded", entity_type: "profile", entity_id: "u1" }), facts),
    false
  );
  assert.equal(isActionItemFulfilled(item({ event_type: "something_new" }), facts), false);
});

/** Minimal Supabase stand-in: records the staff_notifications update, serves lookup rows. */
function mockAdmin(tables: Record<string, any[]>) {
  const updates: { patch: any; filters: [string, string, unknown][] }[] = [];
  const from = (table: string) => {
    const filters: [string, string, unknown][] = [];
    let patch: any = null;
    const rows = () =>
      (tables[table] || []).filter((r) =>
        filters.every(([op, col, val]) =>
          op === "in" ? (val as unknown[]).includes(r[col]) : op === "eq" ? r[col] === val : op === "is" ? r[col] === val : true
        )
      );
    const api: any = {
      select: () => api,
      update: (p: any) => {
        patch = p;
        return api;
      },
      in: (col: string, val: unknown[]) => (filters.push(["in", col, val]), api),
      eq: (col: string, val: unknown) => (filters.push(["eq", col, val]), api),
      is: (col: string, val: unknown) => (filters.push(["is", col, val]), api),
      then: (resolve: (v: any) => void) => {
        if (patch) {
          updates.push({ patch, filters: [...filters] });
          const hit = rows();
          for (const r of hit) Object.assign(r, patch);
          return resolve({ data: hit.map((r) => ({ id: r.id })), error: null });
        }
        return resolve({ data: rows(), error: null });
      },
    };
    return api;
  };
  return { admin: { from } as any, updates };
}

test("autoResolveActionItems sets the manual 'Mark as done' fields only on fulfilled open items", async () => {
  const notifications = [
    { id: "n1", recipient_role: "admin", severity: "action_required", resolved_at: null },
    { id: "n2", recipient_role: "admin", severity: "action_required", resolved_at: null },
  ];
  const { admin, updates } = mockAdmin({
    affiliate_requests: [
      { id: "req1", status: "approved" },
      { id: "req2", status: "pending" },
    ],
    staff_notifications: notifications,
  });

  const nowIso = "2026-12-22T08:00:00.000Z";
  const closed = await autoResolveActionItems(
    admin,
    [item({ id: "n1", entity_id: "req1" }), item({ id: "n2", entity_id: "req2" })],
    nowIso
  );

  assert.deepEqual(closed, ["n1"]);
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0].patch, {
    resolved_at: nowIso,
    resolved_by: null,
    resolved_by_name: AUTO_RESOLVED_BY_NAME,
    is_read: true,
    read_at: nowIso,
  });
  assert.equal(notifications[0].resolved_at, nowIso);
  assert.equal(notifications[1].resolved_at, null, "pending request stays open");
});

test("autoResolveActionItems never throws when a lookup fails", async () => {
  const admin = {
    from: () => {
      throw new Error("boom");
    },
  } as any;
  const closed = await autoResolveActionItems(admin, [item({})]);
  assert.deepEqual(closed, []);
});
