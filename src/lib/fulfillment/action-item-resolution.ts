import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Closes "Action required" items (admin `staff_notifications` with severity
 * `action_required`) once the system can see the work they ask for is done,
 * so admins don't have to click "Mark as done" for things already handled.
 *
 * Items are never deleted: they get the same fields the manual "Mark as done" sets,
 * with `resolved_by_name` = "System".
 *
 * Event types and when they count as handled:
 * - affiliate_request_submitted   the affiliate request was approved or rejected
 * - partner_withdrawal_requested  the withdrawal is no longer pending (e.g. transferred)
 * - trial_applied                 the free trial is no longer pending approval
 * - followup_scheduled / _due     the follow-up was completed or dismissed
 * - payment_*                     the order's card job left "awaiting customer", or the order moved on
 * - employee_card_submitted       the job holding that card was sent to the designer (or later) after the
 *                                 submission, or the member's own card status was moved on since then
 * - branch_card_submitted         same, for every branch card the company submitted around then
 * - invoice_email_failed          the invoice was emailed after all
 * Anything else (e.g. company_template_uploaded) needs a person and stays open.
 */

export const AUTO_RESOLVED_BY_NAME = "System";

export interface OpenActionItem {
  id: string;
  event_type: string;
  entity_type?: string | null;
  entity_id?: string | null;
  profile_id?: string | null;
  dedupe_key?: string | null;
  created_at: string;
}

export interface CardJobItemFact {
  employee_id?: string | null;
  profile_id?: string | null;
  target_type: string;
  updated_at: string;
  job_stage: string | null;
  job_sent_to_designer_at: string | null;
}

export interface ActionItemFacts {
  affiliateRequestStatus: Map<string, string>;
  withdrawalStatus: Map<string, string>;
  /** profile id -> trial_status */
  trialStatus: Map<string, string>;
  followupStatus: Map<string, string>;
  /** order id -> stages of its fulfillment jobs */
  orderJobStages: Map<string, string[]>;
  orderStatus: Map<string, string>;
  /** employee / branch card items, with the stage of the job each sits in */
  cardJobItems: CardJobItemFact[];
  /** employee id -> that team member's `card_process` milestones */
  employeeCardProcess: Map<string, Record<string, { completed?: boolean; updated_at?: string | null }>>;
  /** invoice id -> emailed_at */
  invoiceEmailedAt: Map<string, string | null>;
  /** most recent emailed_at over all invoices (for the "email not configured" item) */
  latestInvoiceEmailedAt: string | null;
}

export function emptyActionItemFacts(): ActionItemFacts {
  return {
    affiliateRequestStatus: new Map(),
    withdrawalStatus: new Map(),
    trialStatus: new Map(),
    followupStatus: new Map(),
    orderJobStages: new Map(),
    orderStatus: new Map(),
    cardJobItems: [],
    employeeCardProcess: new Map(),
    invoiceEmailedAt: new Map(),
    latestInvoiceEmailedAt: null,
  };
}

const INVOICE_EMAIL_KEY_PREFIX = "invoice_email_";
const INVOICE_EMAIL_NOT_CONFIGURED_KEY = "invoice_email_not_configured";
/** A card item counts as part of a submission if it was touched up to this long before the item was raised. */
const CARD_SUBMISSION_WINDOW_MS = 10 * 60 * 1000;
const ORDER_STATUSES_PAST_REVIEW = new Set(["on_work", "delivered", "cancelled"]);
const JOB_STAGES_PAST_DESIGNER = new Set(["printed_ready", "posted", "delivered", "cancelled"]);
/** Team member milestones that mean their card has gone to the designer or further. */
const EMPLOYEE_MILESTONES_PAST_REVIEW = [
  "customer_responded_designing",
  "card_printed_approved",
  "card_posted",
  "card_delivered",
];

function time(iso: string | null | undefined): number {
  const t = iso ? new Date(iso).getTime() : NaN;
  return Number.isFinite(t) ? t : NaN;
}

function invoiceIdFromDedupeKey(key: string | null | undefined): string | null {
  if (!key || key === INVOICE_EMAIL_NOT_CONFIGURED_KEY || !key.startsWith(INVOICE_EMAIL_KEY_PREFIX)) return null;
  return key.slice(INVOICE_EMAIL_KEY_PREFIX.length) || null;
}

function isCardSubmissionHandled(item: OpenActionItem, facts: ActionItemFacts): boolean {
  const raisedAt = time(item.created_at);
  if (!Number.isFinite(raisedAt)) return false;

  const isEmployee = item.event_type === "employee_card_submitted";
  if (isEmployee && item.entity_id) {
    const process = facts.employeeCardProcess.get(item.entity_id) ?? {};
    const movedOn = EMPLOYEE_MILESTONES_PAST_REVIEW.some((key) => {
      const step = process[key];
      return Boolean(step?.completed) && time(step?.updated_at) >= raisedAt;
    });
    if (movedOn) return true;
  }

  const matches = facts.cardJobItems.filter((c) => {
    if (isEmployee) {
      if (c.target_type !== "employee" || !item.entity_id || c.employee_id !== item.entity_id) return false;
    } else {
      const profileId = item.profile_id || item.entity_id;
      if (c.target_type !== "branch" || !profileId || c.profile_id !== profileId) return false;
    }
    return time(c.updated_at) >= raisedAt - CARD_SUBMISSION_WINDOW_MS;
  });
  if (matches.length === 0) return false;

  // Every card from this submission has to have moved on. A card added to a job that was
  // already with the designer stays open until that job is printed (someone may need to tell them).
  return matches.every((c) => {
    if (!c.job_stage) return false;
    if (JOB_STAGES_PAST_DESIGNER.has(c.job_stage)) return true;
    if (c.job_stage === "sent_to_designer") {
      return time(c.job_sent_to_designer_at) >= raisedAt;
    }
    return false;
  });
}

/** Whether the system already knows this Action Required item is handled. Pure. */
export function isActionItemFulfilled(item: OpenActionItem, facts: ActionItemFacts): boolean {
  const type = item.event_type;
  const id = item.entity_id ?? "";

  switch (type) {
    case "affiliate_request_submitted": {
      const status = facts.affiliateRequestStatus.get(id);
      return status === "approved" || status === "rejected";
    }
    case "partner_withdrawal_requested": {
      const status = facts.withdrawalStatus.get(id);
      return Boolean(status) && status !== "pending";
    }
    case "trial_applied": {
      const status = facts.trialStatus.get(item.profile_id || id);
      return Boolean(status) && status !== "pending_approval";
    }
    case "followup_scheduled":
    case "followup_due": {
      const status = facts.followupStatus.get(id);
      return status === "completed" || status === "dismissed";
    }
    case "employee_card_submitted":
    case "branch_card_submitted":
      return isCardSubmissionHandled(item, facts);
    case "invoice_email_failed": {
      if (item.dedupe_key === INVOICE_EMAIL_NOT_CONFIGURED_KEY) {
        return time(facts.latestInvoiceEmailedAt) >= time(item.created_at);
      }
      const invoiceId = invoiceIdFromDedupeKey(item.dedupe_key);
      return Boolean(invoiceId && facts.invoiceEmailedAt.get(invoiceId));
    }
  }

  if (type.startsWith("payment_") && item.entity_type === "order" && id) {
    const stages = facts.orderJobStages.get(id) ?? [];
    if (stages.some((s) => s !== "awaiting_customer")) return true;
    const status = facts.orderStatus.get(id);
    return Boolean(status && ORDER_STATUSES_PAST_REVIEW.has(status));
  }

  return false;
}

function uniq(values: (string | null | undefined)[]): string[] {
  return Array.from(new Set(values.filter((v): v is string => Boolean(v))));
}

/** Loads just the facts the given open items need (one query per kind present). */
export async function loadActionItemFacts(
  admin: SupabaseClient,
  items: OpenActionItem[]
): Promise<ActionItemFacts> {
  const facts = emptyActionItemFacts();
  const ofType = (pred: (t: string) => boolean) => items.filter((i) => pred(i.event_type));

  const affiliateIds = uniq(ofType((t) => t === "affiliate_request_submitted").map((i) => i.entity_id));
  const withdrawalIds = uniq(ofType((t) => t === "partner_withdrawal_requested").map((i) => i.entity_id));
  const trialProfileIds = uniq(ofType((t) => t === "trial_applied").map((i) => i.profile_id || i.entity_id));
  const followupIds = uniq(ofType((t) => t === "followup_scheduled" || t === "followup_due").map((i) => i.entity_id));
  const orderIds = uniq(
    items.filter((i) => i.event_type.startsWith("payment_") && i.entity_type === "order").map((i) => i.entity_id)
  );
  const employeeIds = uniq(ofType((t) => t === "employee_card_submitted").map((i) => i.entity_id));
  const branchProfileIds = uniq(ofType((t) => t === "branch_card_submitted").map((i) => i.profile_id || i.entity_id));
  const invoiceItems = ofType((t) => t === "invoice_email_failed");
  const invoiceIds = uniq(invoiceItems.map((i) => invoiceIdFromDedupeKey(i.dedupe_key)));
  const needsLatestInvoice = invoiceItems.some((i) => i.dedupe_key === INVOICE_EMAIL_NOT_CONFIGURED_KEY);

  // Each lookup is independent; one failing (e.g. table missing) just leaves its items open.
  const run = async (label: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      console.warn(`[Action items] Could not check ${label}:`, err);
    }
  };

  const toMap = (rows: any[] | null | undefined, key: string, value: string) => {
    const m = new Map<string, string>();
    for (const r of rows || []) if (r?.[key] && r?.[value]) m.set(r[key], r[value]);
    return m;
  };

  await Promise.all([
    affiliateIds.length > 0 &&
      run("affiliate requests", async () => {
        const { data } = await admin.from("affiliate_requests").select("id, status").in("id", affiliateIds);
        facts.affiliateRequestStatus = toMap(data, "id", "status");
      }),
    withdrawalIds.length > 0 &&
      run("withdrawals", async () => {
        const { data } = await admin.from("campaign_withdrawals").select("id, status").in("id", withdrawalIds);
        facts.withdrawalStatus = toMap(data, "id", "status");
      }),
    trialProfileIds.length > 0 &&
      run("trials", async () => {
        const { data } = await admin.from("profiles").select("id, trial_status").in("id", trialProfileIds);
        facts.trialStatus = toMap(data, "id", "trial_status");
      }),
    followupIds.length > 0 &&
      run("follow-ups", async () => {
        const { data } = await admin.from("crm_followups").select("id, status").in("id", followupIds);
        facts.followupStatus = toMap(data, "id", "status");
      }),
    orderIds.length > 0 &&
      run("orders", async () => {
        const [{ data: jobs }, { data: orders }] = await Promise.all([
          admin.from("fulfillment_jobs").select("order_id, stage").in("order_id", orderIds),
          admin.from("orders").select("id, status").in("id", orderIds),
        ]);
        for (const j of (jobs || []) as any[]) {
          if (!j.order_id) continue;
          const list = facts.orderJobStages.get(j.order_id) ?? [];
          list.push(j.stage);
          facts.orderJobStages.set(j.order_id, list);
        }
        facts.orderStatus = toMap(orders, "id", "status");
      }),
    (employeeIds.length > 0 || branchProfileIds.length > 0) &&
      run("card items", async () => {
        const columns = "job_id, employee_id, profile_id, target_type, updated_at";
        const [{ data: empRows }, { data: branchRows }] = await Promise.all([
          employeeIds.length > 0
            ? admin.from("fulfillment_job_items").select(columns).eq("target_type", "employee").in("employee_id", employeeIds)
            : Promise.resolve({ data: [] as any[] }),
          branchProfileIds.length > 0
            ? admin.from("fulfillment_job_items").select(columns).eq("target_type", "branch").in("profile_id", branchProfileIds)
            : Promise.resolve({ data: [] as any[] }),
        ]);
        if (employeeIds.length > 0) {
          const { data: employees } = await admin.from("employees").select("id, card_process").in("id", employeeIds);
          for (const e of (employees || []) as any[]) {
            if (e.card_process && typeof e.card_process === "object") facts.employeeCardProcess.set(e.id, e.card_process);
          }
        }
        const rows = [...((empRows || []) as any[]), ...((branchRows || []) as any[])];
        const jobIds = uniq(rows.map((r) => r.job_id));
        const jobs = new Map<string, { stage: string; sent_to_designer_at: string | null }>();
        if (jobIds.length > 0) {
          const { data: jobRows } = await admin
            .from("fulfillment_jobs")
            .select("id, stage, sent_to_designer_at")
            .in("id", jobIds);
          for (const j of (jobRows || []) as any[]) jobs.set(j.id, j);
        }
        facts.cardJobItems = rows.map((r) => ({
          employee_id: r.employee_id,
          profile_id: r.profile_id,
          target_type: r.target_type,
          updated_at: r.updated_at,
          job_stage: jobs.get(r.job_id)?.stage ?? null,
          job_sent_to_designer_at: jobs.get(r.job_id)?.sent_to_designer_at ?? null,
        }));
      }),
    invoiceIds.length > 0 &&
      run("invoices", async () => {
        const { data } = await admin.from("invoices").select("id, emailed_at").in("id", invoiceIds);
        for (const r of (data || []) as any[]) facts.invoiceEmailedAt.set(r.id, r.emailed_at ?? null);
      }),
    needsLatestInvoice &&
      run("latest invoice email", async () => {
        const { data } = await admin
          .from("invoices")
          .select("emailed_at")
          .not("emailed_at", "is", null)
          .order("emailed_at", { ascending: false })
          .limit(1);
        facts.latestInvoiceEmailedAt = ((data || []) as any[])[0]?.emailed_at ?? null;
      }),
  ]);

  return facts;
}

/** Sets the same fields as the manual "Mark as done", only on items still open. */
export async function markActionItemsResolved(
  admin: SupabaseClient,
  ids: string[],
  nowIso = new Date().toISOString()
): Promise<string[]> {
  if (ids.length === 0) return [];
  const { data, error } = await admin
    .from("staff_notifications")
    .update({
      resolved_at: nowIso,
      resolved_by: null,
      resolved_by_name: AUTO_RESOLVED_BY_NAME,
      is_read: true,
      read_at: nowIso,
    })
    .in("id", ids)
    .eq("recipient_role", "admin")
    .eq("severity", "action_required")
    .is("resolved_at", null)
    .select("id");
  if (error) throw new Error(error.message);
  return ((data || []) as any[]).map((r) => r.id);
}

/**
 * Resolves the given open items whose work is already done. Returns the ids it closed.
 * Never throws: this runs beside the real work and must not break it.
 */
export async function autoResolveActionItems(
  admin: SupabaseClient,
  items: OpenActionItem[],
  nowIso = new Date().toISOString()
): Promise<string[]> {
  try {
    if (items.length === 0) return [];
    const facts = await loadActionItemFacts(admin, items);
    const done = items.filter((i) => isActionItemFulfilled(i, facts)).map((i) => i.id);
    return await markActionItemsResolved(admin, done, nowIso);
  } catch (err) {
    console.warn("[Action items] Auto-resolve skipped:", err);
    return [];
  }
}

/** Closes the open items raised under these dedupe keys (e.g. an invoice that has now been emailed). Never throws. */
export async function autoResolveActionItemsByDedupeKeys(
  admin: SupabaseClient,
  dedupeKeys: string[],
  nowIso = new Date().toISOString()
): Promise<void> {
  if (dedupeKeys.length === 0) return;
  try {
    const { error } = await admin
      .from("staff_notifications")
      .update({
        resolved_at: nowIso,
        resolved_by: null,
        resolved_by_name: AUTO_RESOLVED_BY_NAME,
        is_read: true,
        read_at: nowIso,
      })
      .in("dedupe_key", dedupeKeys)
      .eq("recipient_role", "admin")
      .eq("severity", "action_required")
      .is("resolved_at", null);
    if (error) throw new Error(error.message);
  } catch (err) {
    console.warn("[Action items] Auto-resolve by key skipped:", err);
  }
}

export function invoiceEmailDedupeKey(invoiceId: string): string {
  return `${INVOICE_EMAIL_KEY_PREFIX}${invoiceId}`;
}

export { INVOICE_EMAIL_NOT_CONFIGURED_KEY };

const OPEN_ITEM_COLUMNS = "id, event_type, entity_type, entity_id, profile_id, dedupe_key, created_at";

/**
 * Call after an action that may finish Action Required items for one company/user
 * (affiliate decision, trial decision, withdrawal transfer, card job moved, invoice emailed…).
 * Never throws.
 */
export async function autoResolveActionItemsForProfile(
  admin: SupabaseClient,
  profileId: string | null | undefined
): Promise<string[]> {
  if (!profileId) return [];
  try {
    const { data, error } = await admin
      .from("staff_notifications")
      .select(OPEN_ITEM_COLUMNS)
      .eq("recipient_role", "admin")
      .eq("severity", "action_required")
      .eq("profile_id", profileId)
      .is("resolved_at", null)
      .limit(200);
    if (error) throw new Error(error.message);
    return await autoResolveActionItems(admin, (data || []) as unknown as OpenActionItem[]);
  } catch (err) {
    console.warn("[Action items] Auto-resolve for profile skipped:", err);
    return [];
  }
}
