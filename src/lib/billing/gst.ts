/**
 * Delivery charge and GST for every in-app purchase.
 * Used by the checkout screens (to show the price) and by the payment server
 * (to charge it and to print the invoice), so all three always agree.
 */

export type OrderType = "pro_initial" | "team_addon" | "renewal" | "primary_card_addon" | "team_card_addon";

export const ORDER_TYPES: OrderType[] = [
  "pro_initial",
  "team_addon",
  "renewal",
  "primary_card_addon",
  "team_card_addon",
];

/** Flat charge per order (not per card). Renewals ship nothing, so they don't pay it. */
export const DELIVERY_CHARGE = 60;
export const GST_PERCENT = 18;
export const HOME_STATE = "Karnataka";

/** HSN (goods) and SAC (services) codes printed on invoices. Confirm changes with the accountant. */
export const HSN_NFC_CARD = "852352";
export const SAC_MEMBERSHIP = "998315";

/** GST state codes, as printed on invoices and used as the first two digits of a GSTIN. */
export const STATE_CODES: Record<string, string> = {
  "Andaman and Nicobar Islands": "35",
  "Andhra Pradesh": "37",
  "Arunachal Pradesh": "12",
  Assam: "18",
  Bihar: "10",
  Chandigarh: "04",
  Chhattisgarh: "22",
  "Dadra and Nagar Haveli and Daman and Diu": "26",
  Delhi: "07",
  Goa: "30",
  Gujarat: "24",
  Haryana: "06",
  "Himachal Pradesh": "02",
  "Jammu and Kashmir": "01",
  Jharkhand: "20",
  Karnataka: "29",
  Kerala: "32",
  Ladakh: "38",
  Lakshadweep: "31",
  "Madhya Pradesh": "23",
  Maharashtra: "27",
  Manipur: "14",
  Meghalaya: "17",
  Mizoram: "15",
  Nagaland: "13",
  Odisha: "21",
  Puducherry: "34",
  Punjab: "03",
  Rajasthan: "08",
  Sikkim: "11",
  "Tamil Nadu": "33",
  Telangana: "36",
  Tripura: "16",
  "Uttar Pradesh": "09",
  Uttarakhand: "05",
  "West Bengal": "19",
};

export const OTHER_STATES = Object.keys(STATE_CODES).filter((s) => s !== HOME_STATE);

export interface BillingDetails {
  outsideKarnataka: boolean;
  /** Only asked for when outside Karnataka. */
  state: string;
  gstin: string;
  /** Where the invoice PDF is sent. */
  email: string;
}

const EMAIL_PATTERN = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

export function isValidEmail(value: string): boolean {
  return value.length <= 254 && EMAIL_PATTERN.test(value);
}

const GSTIN_PATTERN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export function normalizeGstin(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, "").toUpperCase();
}

/** Starting values for the checkout form: the profile's email, and its GST number if that is valid. */
export function initialBillingDetails(profile: {
  gst_number?: string | null;
  email?: string | null;
}): BillingDetails {
  const email = profile.email?.trim() ?? "";
  const gstin = normalizeGstin(profile.gst_number);
  if (!GSTIN_PATTERN.test(gstin)) return { outsideKarnataka: false, state: "", gstin: "", email };
  const state = OTHER_STATES.find((s) => STATE_CODES[s] === gstin.slice(0, 2)) ?? "";
  return { outsideKarnataka: Boolean(state), state, gstin, email };
}

/** Message to show the customer, or null when the details are fine. */
export function validateBillingDetails(billing: BillingDetails): string | null {
  if (billing.outsideKarnataka && !OTHER_STATES.includes(billing.state)) {
    return "Please select your state.";
  }
  if (!isValidEmail(billing.email.trim())) {
    return "Please enter a valid email address for your invoice.";
  }
  const gstin = normalizeGstin(billing.gstin);
  if (!gstin) return null;
  if (!GSTIN_PATTERN.test(gstin)) {
    return "Please enter a valid 15-character GSTIN, or leave it empty.";
  }
  const state = billingState(billing);
  if (gstin.slice(0, 2) !== STATE_CODES[state]) {
    return `This GSTIN is not registered in ${state}. Please check the state or the GSTIN.`;
  }
  return null;
}

export function billingState(billing: Pick<BillingDetails, "outsideKarnataka" | "state">): string {
  return billing.outsideKarnataka ? billing.state : HOME_STATE;
}

export interface QuoteLine {
  description: string;
  /** Extra lines printed under the description on the invoice. */
  details?: string[];
  hsn: string;
  quantity: number;
  rate: number;
  amount: number;
}

export interface Quote {
  lines: QuoteLine[];
  subtotal: number;
  discount: number;
  delivery: number;
  /** Subtotal - discount + delivery. GST applies to all of it. */
  taxable: number;
  interState: boolean;
  cgst: number;
  sgst: number;
  igst: number;
  taxTotal: number;
  /** Old payments only: the paisa or two that makes the split add up to what was paid. */
  roundOff?: number;
  /** Old payments only: the cards were shipped free. */
  freeDelivery?: boolean;
  /** The plan's dates at the time of checkout (null: no date). See planPeriodFor. */
  planStartedAt?: string | null;
  planExpiresAt?: string | null;
  planIsTrial?: boolean;
  total: number;
}

const roundPaise = (rupees: number) => Math.round((rupees + Number.EPSILON) * 100) / 100;

export function buildQuote(input: {
  orderType: OrderType;
  lines: QuoteLine[];
  discount?: number;
  outsideKarnataka: boolean;
}): Quote {
  const subtotal = roundPaise(input.lines.reduce((sum, line) => sum + line.amount, 0));
  const discount = Math.min(subtotal, Math.max(0, input.discount ?? 0));
  const delivery = input.orderType === "renewal" ? 0 : DELIVERY_CHARGE;
  const taxable = roundPaise(subtotal - discount + delivery);
  const interState = input.outsideKarnataka;
  const half = roundPaise((taxable * GST_PERCENT) / 200);
  const igst = interState ? roundPaise((taxable * GST_PERCENT) / 100) : 0;
  const cgst = interState ? 0 : half;
  const sgst = interState ? 0 : half;
  const taxTotal = roundPaise(cgst + sgst + igst);
  return {
    lines: input.lines,
    subtotal,
    discount,
    delivery,
    taxable,
    interState,
    cgst,
    sgst,
    igst,
    taxTotal,
    total: roundPaise(taxable + taxTotal),
  };
}

function line(description: string, hsn: string, quantity: number, rate: number, details?: string[]): QuoteLine {
  return { description, details, hsn, quantity, rate, amount: quantity * rate };
}

/** What goes on the bill for each kind of purchase. */
export const orderLines = {
  proInitial: (basePrice: number, extraCards: number, extraCardPrice: number): QuoteLine[] => [
    line("nammainfo.in Membership", SAC_MEMBERSHIP, 1, basePrice, [
      "1 year membership",
      "Includes 1 custom primary NFC card",
    ]),
    ...(extraCards > 0 ? [line("Additional Primary NFC Card", HSN_NFC_CARD, extraCards, extraCardPrice)] : []),
  ],
  primaryCards: (quantity: number, unitPrice: number): QuoteLine[] => [
    line("Additional Primary NFC Card", HSN_NFC_CARD, quantity, unitPrice),
  ],
  teamSlots: (quantity: number, unitPrice: number): QuoteLine[] => [
    line("Team / Branch NFC Card", HSN_NFC_CARD, quantity, unitPrice, ["Digital profile and physical NFC card"]),
  ],
  teamCards: (members: { name: string; quantity: number }[], unitPrice: number): QuoteLine[] => [
    line(
      "Additional Team Member NFC Card",
      HSN_NFC_CARD,
      members.reduce((sum, m) => sum + m.quantity, 0),
      unitPrice,
      members.map((m) => `${m.name} - ${m.quantity} ${m.quantity === 1 ? "card" : "cards"}`)
    ),
  ],
  renewal: (totalCards: number, unitPrice: number): QuoteLine[] => [
    line("nammainfo.in Membership Renewal", SAC_MEMBERSHIP, totalCards, unitPrice, [
      "1 year, primary card" +
        (totalCards > 1 ? ` and ${totalCards - 1} team / branch ${totalCards === 2 ? "card" : "cards"}` : ""),
    ]),
  ],
};

/**
 * Bill for a payment made before GST was charged separately: the amount paid
 * is final and already includes the GST, and delivery was free.
 */
export function buildInclusiveQuote(input: {
  orderType: OrderType;
  cardQuantity: number;
  amountPaid: number;
  outsideKarnataka: boolean;
}): Quote {
  const paid = Math.round(input.amountPaid * 100);
  const interState = input.outsideKarnataka;
  const taxOn = (taxable: number) =>
    interState ? Math.round((taxable * GST_PERCENT) / 100) : 2 * Math.round((taxable * GST_PERCENT) / 200);

  // In paise. Rounding can leave the sum a paisa off, so try the neighbours too.
  const nearest = Math.round((paid * 100) / (100 + GST_PERCENT));
  const taxable = [nearest, nearest - 1, nearest + 1].find((t) => t + taxOn(t) === paid) ?? nearest;
  const tax = taxOn(taxable);
  const amount = taxable / 100;

  const quantity = Math.max(1, input.cardQuantity);
  const rate = roundPaise(amount / quantity);
  const [item] =
    input.orderType === "pro_initial"
      ? orderLines.proInitial(amount, 0, 0)
      : input.orderType === "renewal"
      ? orderLines.renewal(quantity, rate)
      : input.orderType === "team_addon"
      ? orderLines.teamSlots(quantity, rate)
      : orderLines.primaryCards(quantity, rate);
  if (input.orderType === "pro_initial" && quantity > 1) {
    item.details = ["1 year membership", `Includes ${quantity} custom primary NFC cards`];
  }
  item.amount = amount;

  return {
    lines: [item],
    subtotal: amount,
    discount: 0,
    delivery: 0,
    freeDelivery: input.orderType !== "renewal",
    taxable: amount,
    interState,
    cgst: interState ? 0 : tax / 200,
    sgst: interState ? 0 : tax / 200,
    igst: interState ? tax / 100 : 0,
    taxTotal: tax / 100,
    roundOff: (paid - taxable - tax) / 100,
    total: paid / 100,
  };
}

/** "₹1,999" or "₹660.80": paise only when there are any. */
export function formatRupees(amount: number): string {
  const decimals = Number.isInteger(amount) ? 0 : 2;
  return `₹${amount.toLocaleString("en-IN", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}

export const PLAN_YEAR_MS = 365 * 24 * 60 * 60 * 1000;

export interface PlanPeriod {
  from: string;
  to: string;
  /** Unused free trial days added on top of the year. The dates include them. */
  trialDays?: number;
}

/** Calendar days between two moments, in Indian time, so the count matches the printed dates. */
function daysBetween(from: number, to: number): number {
  const IST = 5.5 * 60 * 60 * 1000;
  const DAY = 24 * 60 * 60 * 1000;
  return Math.floor((to + IST) / DAY) - Math.floor((from + IST) / DAY);
}

/** "365 days + 77 free trial days = 442 days" */
export function planDaysLabel(trialDays: number): string {
  const year = PLAN_YEAR_MS / (24 * 60 * 60 * 1000);
  if (trialDays <= 0) return `${year} days`;
  return `${year} days + ${trialDays} free trial ${trialDays === 1 ? "day" : "days"} = ${year + trialDays} days`;
}

/**
 * The plan dates to show for a payment, or null when they are not known.
 * Same rules as fulfill-payment.ts: Pro runs a year from payment, plus any unused
 * free trial days, and a renewal adds a year to the end of the current plan. Cards bought during a plan follow
 * the primary card, so they show that plan's own start and end.
 */
export function planPeriodFor(
  orderType: OrderType,
  paidAt: string,
  plan: { planStartedAt?: string | null; planExpiresAt?: string | null; planIsTrial?: boolean }
): PlanPeriod | null {
  const { planStartedAt, planExpiresAt, planIsTrial } = plan;
  const paid = new Date(paidAt).getTime();
  const expires = planExpiresAt ? new Date(planExpiresAt).getTime() : 0;
  const period = (from: number, to: number) => ({
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
  });
  if (orderType === "pro_initial" || (orderType === "renewal" && planIsTrial)) {
    const yearStart = planIsTrial ? Math.max(paid, expires) : paid;
    return { ...period(paid, yearStart + PLAN_YEAR_MS), trialDays: daysBetween(paid, yearStart) };
  }
  if (orderType === "renewal") {
    if (planExpiresAt === undefined) return null;
    const start = Math.max(paid, expires);
    return period(start, start + PLAN_YEAR_MS);
  }
  if (expires <= paid) return null;
  // The start date on the profile is the first purchase and stays the same on
  // renewal, so find the plan year the payment falls in. The first one can be
  // longer than a year (unused free trial days).
  const firstStart = planStartedAt ? new Date(planStartedAt).getTime() : 0;
  let start = expires - PLAN_YEAR_MS;
  while (start > paid) start -= PLAN_YEAR_MS;
  const isFirstYear = daysBetween(firstStart, start) < 365;
  return period(isFirstYear ? Math.min(firstStart, paid) : start, expires);
}

/** Name of a purchase, for order lists. */
export function orderTypeLabel(orderType: string, quantity: number): string {
  switch (orderType) {
    case "pro_initial":
      return "Custom NFC Smart Card";
    case "team_addon":
      return `Team Cards (${quantity} IDs)`;
    case "primary_card_addon":
      return `Additional Primary Cards (${quantity})`;
    case "team_card_addon":
      return `Additional Team Member Cards (${quantity})`;
    default:
      return "Membership Renewal";
  }
}
