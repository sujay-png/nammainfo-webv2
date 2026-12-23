/**
 * "What best describes your business?" — required, asked in onboarding and
 * the About section. Review suggestions are written differently for each
 * type, so a retail shop never gets "the way they made it" style reviews
 * and a freelancer's reviews talk about one person, not "the staff".
 */
export type BusinessType =
  | "retailer"
  | "wholesaler"
  | "distributor"
  | "manufacturer"
  | "service_provider"
  | "agency"
  | "freelancer";

export const BUSINESS_TYPES: { value: BusinessType; label: string; hint: string }[] = [
  { value: "retailer", label: "Retailer / Shop", hint: "We sell products to customers" },
  { value: "wholesaler", label: "Wholesaler", hint: "We sell in bulk to shops and businesses" },
  { value: "distributor", label: "Distributor / Dealer", hint: "We supply brands we are authorised for" },
  { value: "manufacturer", label: "Manufacturer / Maker", hint: "We make our own products" },
  { value: "service_provider", label: "Service provider", hint: "Our team does the work" },
  { value: "agency", label: "Agency / Consultant", hint: "We plan, advise or manage for clients" },
  { value: "freelancer", label: "Freelancer", hint: "I work independently for clients" },
];

export function businessTypeLabel(v?: string | null): string | null {
  return BUSINESS_TYPES.find((t) => t.value === v)?.label ?? null;
}

/* ------------------------------------------------------------------ */
/*  Per category: how they offer these products / services             */
/*                                                                      */
/*  Since 23 Dec 2026 the type is chosen for each category of products */
/*  and services (Edit → Services & Products), not once for the whole  */
/*  business. A company that does IT services AND sells laptops picks   */
/*  "Our team does it" for its services and "We sell them" for its      */
/*  laptops. It is stored on every item as `role` (same values as       */
/*  BusinessType). profiles.business_type is only a fallback for items  */
/*  saved before this.                                                  */
/* ------------------------------------------------------------------ */

export type ItemKind = "service" | "product";
export type ProductRole = "retailer" | "manufacturer" | "wholesaler" | "distributor";
export type ServiceRole = "service_provider" | "agency" | "freelancer";
export type ItemRole = ProductRole | ServiceRole;

export const PRODUCT_ROLES: { value: ProductRole; label: string; hint: string }[] = [
  { value: "retailer", label: "We sell them", hint: "Shop / retail" },
  { value: "manufacturer", label: "We make them", hint: "Our own products" },
  { value: "wholesaler", label: "We sell in bulk", hint: "To shops and businesses" },
  { value: "distributor", label: "Authorised dealer", hint: "Brands we supply" },
];

export const SERVICE_ROLES: { value: ServiceRole; label: string; hint: string }[] = [
  { value: "service_provider", label: "Our team does it", hint: "Service provider" },
  { value: "agency", label: "We plan or advise", hint: "Agency / consultant" },
  { value: "freelancer", label: "I do it myself", hint: "Freelancer" },
];

export function rolesFor(kind: ItemKind) {
  return kind === "product" ? PRODUCT_ROLES : SERVICE_ROLES;
}

export function isRoleFor(kind: ItemKind, role: string | null | undefined): role is ItemRole {
  return !!role && rolesFor(kind).some((r) => r.value === role);
}

/** Words in a category's name that tell us how it's offered ("Our manufactured furniture"). */
const HINTS: { re: RegExp; role: ItemRole; kind: ItemKind }[] = [
  { re: /manufactur|we make|handmade|hand made|factory|in-house|own brand|homemade|home made/i, role: "manufacturer", kind: "product" },
  { re: /wholesale|bulk/i, role: "wholesaler", kind: "product" },
  { re: /dealer|distribut|authori[sz]ed|franchise/i, role: "distributor", kind: "product" },
  { re: /consult|advis|agency|strategy|planning|audit/i, role: "agency", kind: "service" },
];

/**
 * Best starting role for a new category, so most people never change it:
 * 1. a hint in the category's name ("Wholesale rice" -> wholesaler),
 * 2. what they picked most for their other categories of this kind,
 * 3. the old business-wide type, if it fits this kind,
 * 4. "We sell them" for products, "Our team does it" for services.
 */
export function suggestRole(
  kind: ItemKind,
  categoryName: string,
  sameKindItems: { role?: string | null }[],
  businessType?: string | null,
): ItemRole {
  const hint = HINTS.find((h) => h.kind === kind && h.re.test(categoryName));
  if (hint) return hint.role;
  const counts = new Map<string, number>();
  for (const it of sameKindItems) if (isRoleFor(kind, it.role)) counts.set(it.role!, (counts.get(it.role!) ?? 0) + 1);
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (top) return top as ItemRole;
  if (isRoleFor(kind, businessType)) return businessType;
  return kind === "product" ? "retailer" : "service_provider";
}

/** The role an item is written about: its own, else the old business-wide type, else a neutral default. */
export function itemRole(kind: ItemKind, role: string | null | undefined, businessType?: string | null): ItemRole | null {
  if (isRoleFor(kind, role)) return role;
  if (isRoleFor(kind, businessType)) return businessType;
  return null;
}
