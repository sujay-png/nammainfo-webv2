/**
 * Contact labels (stored as contacts.category) and label groups.
 *
 * A label group is a named folder of labels, e.g.
 *   "BBB events" = ["Bbb - Ponda", "Bbb - Hyderabad", "BBB - VIJAYAVADA"]
 * Groups belong to the business (profiles.contact_label_groups, migration
 * 20261201). Filtering by a group shows contacts with any of its labels.
 */
export interface LabelGroup {
  id: string;
  name: string;
  labels: string[];
}

/** Labels every business has. They can't be renamed or deleted. */
export const BUILT_IN_LABELS = ["New", "Customer", "Lead", "Supplier", "Partner", "Personal"];
export const MAX_LABEL_LENGTH = 24;
export const MAX_GROUPS = 30;

export const newGroupId = () => Math.random().toString(36).slice(2, 10);

export function cleanLabelGroups(value: unknown): LabelGroup[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((g) => {
      if (!g || typeof g !== "object") return null;
      const o = g as Record<string, unknown>;
      const name = typeof o.name === "string" ? o.name.trim().slice(0, 40) : "";
      if (!name) return null;
      const labels = Array.isArray(o.labels)
        ? Array.from(new Set(o.labels.filter((l): l is string => typeof l === "string" && !!l.trim()).map((l) => l.trim())))
        : [];
      return { id: typeof o.id === "string" ? o.id : newGroupId(), name, labels };
    })
    .filter((g): g is LabelGroup => !!g)
    .slice(0, MAX_GROUPS);
}

/** "  bbb -  ponda " → "Bbb - ponda" (first letter capital, single spaces, max 24). */
export function tidyLabel(input: string): string {
  const c = input.trim().replace(/\s+/g, " ").slice(0, MAX_LABEL_LENGTH);
  return c ? c[0].toUpperCase() + c.slice(1) : "";
}

/** The value of a label filter: "All", a label, or "group:<id>". */
export function matchesLabelFilter(label: string, filter: string, groups: LabelGroup[]): boolean {
  if (filter === "All") return true;
  if (filter.startsWith("group:")) {
    const g = groups.find((x) => `group:${x.id}` === filter);
    return !!g && g.labels.includes(label);
  }
  return label === filter;
}

/** Display name of a label filter value. */
export function labelFilterName(filter: string, groups: LabelGroup[]): string {
  if (filter === "All") return "All labels";
  if (filter.startsWith("group:")) return groups.find((x) => `group:${x.id}` === filter)?.name ?? "Group";
  return filter;
}

/** Labels split into their groups, then the rest ("Other labels"). */
export function groupLabels(labels: string[], groups: LabelGroup[]) {
  const inGroup = new Set<string>();
  const sections = groups
    .map((g) => {
      const ls = g.labels.filter((l) => labels.includes(l));
      ls.forEach((l) => inGroup.add(l));
      return { id: g.id, name: g.name, labels: ls };
    })
    .filter((s) => s.labels.length > 0);
  const rest = labels.filter((l) => !inGroup.has(l));
  return { sections, rest };
}
