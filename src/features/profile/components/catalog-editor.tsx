"use client";

/**
 * Services / Products editor, organised as categories:
 *
 *   Laptops & accessories        How do you offer these?  [We sell them] [We make them] …
 *     · Dell Inspiron 15
 *     · HP Pavilion
 *   IT support                   How do you offer these?  [Our team does it] [We plan or advise] …
 *     · Network setup
 *
 * The "how" is chosen per category, not once for the whole business, so a
 * company that both does services and sells products never has to pick one.
 * It is saved on every item as `role` and drives the review suggestions on
 * the public card. New categories get a sensible role straight away
 * (suggestRole), so most people never touch it.
 */
import { useState } from "react";
import { Check, FolderPlus, Pencil, X } from "lucide-react";
import {
  isRoleFor,
  rolesFor,
  suggestRole,
  type ItemKind,
} from "@/features/business-type/lib/business-types";

export type CatalogItem = {
  name: string;
  description?: string;
  price?: string;
  category?: string;
  image_url?: string;
  role?: string;
};

type Props = {
  kind: ItemKind;
  items: CatalogItem[];
  onChange: (items: CatalogItem[]) => void;
  /** Old business-wide type, used only as a starting point. */
  businessType?: string | null;
  /** Renders the item rows of one category (the existing item list editor). */
  renderList: (groupItems: CatalogItem[], setGroupItems: (next: CatalogItem[]) => void) => React.ReactNode;
};

const cat = (it: CatalogItem) => it.category?.trim() ?? "";

export default function CatalogEditor({ kind, items, onChange, businessType, renderList }: Props) {
  const [newName, setNewName] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameTo, setRenameTo] = useState("");
  // Role picked for a category before it has any items with a name.
  const [picked, setPicked] = useState<Record<string, string>>({});

  // Categories in the order they first appear; items without one go last.
  const names: string[] = [];
  for (const it of items) if (cat(it) && !names.includes(cat(it))) names.push(cat(it));
  const hasLoose = items.some((it) => !cat(it));
  const groups = hasLoose || names.length === 0 ? [...names, ""] : names;

  const inGroup = (g: string) => items.filter((it) => cat(it) === g);

  function roleOf(g: string): string {
    const own = inGroup(g).map((it) => it.role).filter((r) => isRoleFor(kind, r)) as string[];
    if (own.length) {
      const counts = new Map<string, number>();
      own.forEach((r) => counts.set(r, (counts.get(r) ?? 0) + 1));
      return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    }
    return picked[g] ?? suggestRole(kind, g, items, businessType);
  }

  /** Rebuild the full list, one category after another. */
  function rebuild(replace: Record<string, CatalogItem[]>, order = groups) {
    const out: CatalogItem[] = [];
    for (const g of order) {
      const list = replace[g] ?? inGroup(g);
      const role = roleOf(g);
      for (const it of list) out.push({ ...it, category: g, role: isRoleFor(kind, it.role) ? it.role : role });
    }
    onChange(out);
  }

  function setRole(g: string, role: string) {
    setPicked((p) => ({ ...p, [g]: role }));
    rebuild({ [g]: inGroup(g).map((it) => ({ ...it, role })) });
  }

  function addCategory() {
    const name = newName.trim().slice(0, 40);
    if (!name) return;
    setNewName("");
    if (groups.includes(name)) return;
    const role = suggestRole(kind, name, items, businessType);
    onChange([...items, { name: "", description: "", price: "", image_url: "", category: name, role }]);
  }

  function rename(from: string) {
    const to = renameTo.trim().slice(0, 40);
    setRenaming(null);
    if (!to || to === from) return;
    onChange(items.map((it) => (cat(it) === from ? { ...it, category: to } : it)));
  }

  /** Remove the category; its items stay and move to "Other". */
  function ungroup(g: string) {
    onChange(items.map((it) => (cat(it) === g ? { ...it, category: "" } : it)));
  }

  const noun = kind === "product" ? "products" : "services";
  const roles = rolesFor(kind);

  return (
    <div className="space-y-3">
      {groups.map((g) => {
        const list = inGroup(g);
        const role = roleOf(g);
        const title = g || (names.length ? `Other ${noun}` : kind === "product" ? "Products" : "Services");
        return (
          <div key={g || "__other"} className="rounded-xl border border-ink-200 bg-ink-50/60 p-3">
            <div className="flex items-center gap-2">
              {renaming === g ? (
                <>
                  <input
                    autoFocus
                    value={renameTo}
                    maxLength={40}
                    onChange={(e) => setRenameTo(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        rename(g);
                      }
                      if (e.key === "Escape") setRenaming(null);
                    }}
                    placeholder="Category name"
                    className="min-w-0 flex-1 rounded-lg border border-ink-300 bg-white px-2 py-1 text-sm font-semibold outline-none focus:border-ink-500"
                  />
                  <button type="button" onClick={() => rename(g)} aria-label="Save name" className="rounded-lg p-1 text-ink-600 hover:bg-ink-100">
                    <Check size={14} />
                  </button>
                </>
              ) : (
                <>
                  <p className="min-w-0 truncate text-sm font-semibold text-ink-900">{title}</p>
                  <button
                    type="button"
                    onClick={() => {
                      setRenaming(g);
                      setRenameTo(g);
                    }}
                    aria-label={g ? `Rename ${g}` : "Name this category"}
                    title={g ? "Rename" : "Give these a category name"}
                    className="rounded-lg p-1 text-ink-400 hover:bg-ink-100 hover:text-ink-700"
                  >
                    <Pencil size={12} />
                  </button>
                  {g && (
                    <button
                      type="button"
                      onClick={() => ungroup(g)}
                      aria-label={`Remove category ${g}`}
                      title={`Remove category (its ${noun} move to Other)`}
                      className="rounded-lg p-1 text-ink-400 hover:bg-ink-100 hover:text-red-500"
                    >
                      <X size={12} />
                    </button>
                  )}
                  <span className="ml-auto shrink-0 text-[11px] tabular-nums text-ink-400">
                    {list.filter((it) => it.name.trim()).length}
                  </span>
                </>
              )}
            </div>

            <p className="mt-2 text-[11px] font-medium text-ink-500">How do you offer these?</p>
            <div className="mt-1 flex flex-wrap gap-1.5" role="radiogroup" aria-label={`How do you offer ${title}?`}>
              {roles.map((r) => {
                const active = role === r.value;
                return (
                  <button
                    key={r.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    title={r.hint}
                    onClick={() => setRole(g, r.value)}
                    className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                      active ? "border-ink-950 bg-ink-950 text-white" : "border-ink-200 bg-white text-ink-600 hover:border-ink-400"
                    }`}
                  >
                    {r.label}
                  </button>
                );
              })}
            </div>

            <div className="mt-3">{renderList(list, (next) => rebuild({ [g]: next }))}</div>
          </div>
        );
      })}

      <div className="flex items-center gap-2">
        <input
          value={newName}
          maxLength={40}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addCategory();
            }
          }}
          placeholder={kind === "product" ? "New category, e.g. Laptops" : "New category, e.g. IT support"}
          className="min-w-0 flex-1 rounded-lg border border-ink-200 bg-white px-2.5 py-2 text-xs outline-none focus:border-ink-400"
        />
        <button
          type="button"
          onClick={addCategory}
          disabled={!newName.trim()}
          className="flex shrink-0 items-center gap-1.5 rounded-lg border border-ink-200 px-2.5 py-2 text-xs font-medium text-ink-600 transition hover:border-ink-400 disabled:opacity-40"
        >
          <FolderPlus size={13} />
          Add category
        </button>
      </div>
    </div>
  );
}
