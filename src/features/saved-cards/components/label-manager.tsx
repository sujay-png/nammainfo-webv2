"use client";

import { useState } from "react";
import { Check, FolderPlus, Loader2, Lock, Pencil, Trash2, X } from "lucide-react";
import Sheet, { ui } from "@/components/ui/sheet";
import {
  BUILT_IN_LABELS,
  MAX_GROUPS,
  MAX_LABEL_LENGTH,
  newGroupId,
  tidyLabel,
  type LabelGroup,
} from "@/features/contacts/lib/labels";

/**
 * Contacts → Labels → "Edit labels & groups".
 * - Rename or delete a label on every contact at once (built-in labels stay).
 * - Label groups: named folders of labels, e.g. "BBB events". Filtering by a
 *   group shows contacts with any of its labels.
 * Only the business owner can change these; team members see them read-only.
 */
export default function LabelManager({
  labels,
  counts,
  groups: initialGroups,
  canEdit,
  onRename,
  onSaveGroups,
  onClose,
}: {
  labels: string[];
  counts: Record<string, number>;
  groups: LabelGroup[];
  canEdit: boolean;
  /** newLabel "" = delete (contacts go back to "New"). Returns an error message or null. */
  onRename: (oldLabel: string, newLabel: string) => Promise<string | null>;
  onSaveGroups: (groups: LabelGroup[]) => Promise<string | null>;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"labels" | "groups">("labels");
  const [editingLabel, setEditingLabel] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [groups, setGroups] = useState<LabelGroup[]>(initialGroups);
  const [groupsDirty, setGroupsDirty] = useState(false);
  const [savedNote, setSavedNote] = useState<string | null>(null);

  const isBuiltIn = (l: string) => BUILT_IN_LABELS.includes(l);

  async function rename(old: string) {
    const next = tidyLabel(draft);
    if (!next) return setError("Type a label name.");
    if (next === old) return setEditingLabel(null);
    if (labels.some((l) => l.toLowerCase() === next.toLowerCase() && l !== old)) {
      // Merging two labels is allowed, but say so.
      if (!window.confirm(`"${next}" already exists. Move all "${old}" contacts into "${next}"?`)) return;
    }
    setBusy(true);
    setError(null);
    const err = await onRename(old, next);
    setBusy(false);
    if (err) return setError(err);
    // Keep groups pointing at the new name.
    setGroups((gs) => gs.map((g) => ({ ...g, labels: Array.from(new Set(g.labels.map((l) => (l === old ? next : l)))) })));
    setEditingLabel(null);
    setSavedNote(`Renamed to "${next}".`);
  }

  async function remove(label: string) {
    setBusy(true);
    setError(null);
    const err = await onRename(label, "");
    setBusy(false);
    setConfirmDelete(null);
    if (err) return setError(err);
    setGroups((gs) => gs.map((g) => ({ ...g, labels: g.labels.filter((l) => l !== label) })));
    setSavedNote(`Deleted "${label}". Those contacts are back in New.`);
  }

  function patchGroup(id: string, change: Partial<LabelGroup>) {
    setGroups((gs) => gs.map((g) => (g.id === id ? { ...g, ...change } : g)));
    setGroupsDirty(true);
  }

  async function saveGroups() {
    const clean = groups
      .map((g) => ({ ...g, name: g.name.trim().slice(0, 40) }))
      .filter((g) => g.name);
    if (clean.length !== groups.length) return setError("Give every group a name, or delete it.");
    setBusy(true);
    setError(null);
    const err = await onSaveGroups(clean);
    setBusy(false);
    if (err) return setError(err);
    setGroupsDirty(false);
    setSavedNote("Groups saved.");
  }

  const groupLabelsList = labels.filter((l) => l !== "New");

  return (
    <Sheet
      title="Labels & groups"
      description={canEdit ? "Rename or delete labels, and put them into groups." : "Only your business owner can change labels."}
      onClose={onClose}
      zIndex={94}
      footer={
        tab === "groups" && canEdit ? (
          <button type="button" onClick={saveGroups} disabled={busy || !groupsDirty} className={ui.primary}>
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} Save groups
          </button>
        ) : undefined
      }
    >
      <div className="mb-4 grid grid-cols-2 gap-1 rounded-lg bg-[var(--muted)] p-1 text-sm font-medium">
        {(["labels", "groups"] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`rounded-md py-1.5 transition ${tab === t ? "bg-[var(--card)] shadow-sm" : "text-[var(--muted-foreground)]"}`}
          >
            {t === "labels" ? "Labels" : `Groups${groups.length ? ` (${groups.length})` : ""}`}
          </button>
        ))}
      </div>

      {savedNote && !error && <p className="mb-3 rounded-lg bg-[var(--muted)] px-3 py-2 text-xs">{savedNote}</p>}
      {error && <p className={`${ui.error} !mt-0 mb-3`}>{error}</p>}

      {tab === "labels" ? (
        <ul className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--card)]">
          {labels.map((l) => (
            <li key={l} className="border-b border-[var(--border)] px-3.5 py-2.5 last:border-b-0">
              {editingLabel === l ? (
                <div className="flex items-center gap-2">
                  <input
                    autoFocus
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && rename(l)}
                    maxLength={MAX_LABEL_LENGTH}
                    className={`${ui.input} !h-9 !text-sm`}
                  />
                  <button type="button" onClick={() => rename(l)} disabled={busy} aria-label="Save label" className="rounded-md p-2 hover:bg-[var(--muted)]">
                    {busy ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}
                  </button>
                  <button type="button" onClick={() => setEditingLabel(null)} aria-label="Cancel" className="rounded-md p-2 hover:bg-[var(--muted)]">
                    <X size={15} />
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-sm">{l}</span>
                  <span className="shrink-0 text-xs tabular-nums text-[var(--muted-foreground)]">{counts[l] ?? 0}</span>
                  {isBuiltIn(l) ? (
                    <span title="Built-in label" className="flex items-center gap-1 px-2 text-[11px] text-[var(--muted-foreground)]">
                      <Lock size={11} /> Built-in
                    </span>
                  ) : canEdit ? (
                    confirmDelete === l ? (
                      <button
                        type="button"
                        onClick={() => remove(l)}
                        disabled={busy}
                        className="rounded-md bg-red-500/10 px-2 py-1 text-[11px] font-medium text-red-600 dark:text-red-400"
                      >
                        Delete {counts[l] ?? 0}?
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingLabel(l);
                            setDraft(l);
                            setError(null);
                          }}
                          aria-label={`Rename ${l}`}
                          className="rounded-md p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]"
                        >
                          <Pencil size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDelete(l)}
                          aria-label={`Delete ${l}`}
                          className="rounded-md p-1.5 text-[var(--muted-foreground)] hover:bg-red-500/10 hover:text-red-600"
                        >
                          <Trash2 size={14} />
                        </button>
                      </>
                    )
                  ) : null}
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <div className="space-y-3">
          {groups.length === 0 && (
            <p className="rounded-xl border border-dashed border-[var(--border)] px-4 py-6 text-center text-[13px] text-[var(--muted-foreground)]">
              Put related labels together, for example a group <b>BBB events</b> with Bbb - Ponda, Bbb - Hyderabad and
              BBB - Vijayavada. Then filter by the whole group at once.
            </p>
          )}
          {groups.map((g) => (
            <div key={g.id} className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3">
              <div className="flex items-center gap-2">
                <input
                  value={g.name}
                  onChange={(e) => patchGroup(g.id, { name: e.target.value })}
                  disabled={!canEdit}
                  placeholder="Group name, e.g. BBB events"
                  maxLength={40}
                  className={`${ui.input} !h-9 !text-sm font-medium`}
                />
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => {
                      setGroups((gs) => gs.filter((x) => x.id !== g.id));
                      setGroupsDirty(true);
                    }}
                    aria-label={`Delete group ${g.name}`}
                    className="rounded-md p-2 text-[var(--muted-foreground)] hover:bg-red-500/10 hover:text-red-600"
                  >
                    <Trash2 size={15} />
                  </button>
                )}
              </div>
              <p className="mb-1.5 mt-2.5 text-[11px] text-[var(--muted-foreground)]">
                {canEdit ? "Tap labels to add or remove them:" : "Labels in this group:"}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {groupLabelsList.map((l) => {
                  const on = g.labels.includes(l);
                  if (!canEdit && !on) return null;
                  return (
                    <button
                      key={l}
                      type="button"
                      disabled={!canEdit}
                      onClick={() => patchGroup(g.id, { labels: on ? g.labels.filter((x) => x !== l) : [...g.labels, l] })}
                      aria-pressed={on}
                      className={`flex h-7 items-center gap-1 rounded-md border px-2.5 text-xs font-medium transition ${
                        on
                          ? "border-[var(--foreground)] bg-[var(--foreground)] text-[var(--background)]"
                          : "border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                      }`}
                    >
                      {on && <Check size={11} />}
                      {l}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
          {canEdit && groups.length < MAX_GROUPS && (
            <button
              type="button"
              onClick={() => {
                setGroups((gs) => [...gs, { id: newGroupId(), name: "", labels: [] }]);
                setGroupsDirty(true);
              }}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--border)] py-3 text-sm font-medium text-[var(--muted-foreground)] transition hover:border-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            >
              <FolderPlus size={15} /> New group
            </button>
          )}
        </div>
      )}
    </Sheet>
  );
}
