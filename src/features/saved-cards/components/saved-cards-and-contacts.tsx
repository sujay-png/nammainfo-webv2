"use client";

import { displayPhone, formatPhone as formatPhoneIntl, telHref, whatsappDigits } from "@/lib/phone";
import { PhoneInput } from "@/components/forms/phone-input";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertCircle,
  Bookmark,
  Check,
  ChevronRight,
  IdCard,
  ImageUp,
  Mail,
  MessageCircle,
  Pencil,
  Phone,
  Plus,
  Search,
  Settings2,
  Trash2,
  UserRound,
  UserPlus,
  MoreVertical,
  Loader2,
  Camera,
  HeartHandshake,
} from "lucide-react";
import { compressCardPhoto } from "@/features/contacts/lib/compress-card-photo";
import {
  BUILT_IN_LABELS,
  cleanLabelGroups,
  groupLabels,
  labelFilterName,
  matchesLabelFilter,
  tidyLabel,
  type LabelGroup,
} from "@/features/contacts/lib/labels";
import { ClearFilters, FilterButton, PickerSheet, type PickerSection } from "./filter-bar";
import LabelManager from "./label-manager";
import { useNoteAutosave, type NoteSaveStatus } from "../hooks/use-note-autosave";
import { createClient } from "@/supabase/client";
import { useAccount } from "@/hooks/use-account";
import { flushPendingSaves, readSavedCache, savedKey, writeSavedCache, type SavedCardSummary } from "@/features/saved-cards/services/saved-cards.service";
import { resolveSavedCards, selectMySavedRows } from "@/features/saved-cards/lib/resolve-saved-cards";
import type { ContactRow } from "@/supabase/database-types";
import { formatDistanceToNow } from "@/lib/utils";
import Avatar from "@/components/ui/avatar";
import Sheet, { ui } from "@/components/ui/sheet";
import { deleteCardPhotos, getCardPhotoUrls } from "@/features/contacts/services/business-card-upload.service";
import { listMyBranches } from "@/features/branches/services/branches.service";
import type { Branch } from "@/features/branches/types";
import GreetSheet from "@/features/whatsapp-greet/components/greet-sheet";
import { saveContactFromUrl } from "@/features/save-contact/lib/save-contact";

/* ------------------------------------------------------------------ */
/*  Saved: two tabs                                                     */
/*   - Saved cards: Namma Info cards you (or your team) tapped           */
/*   - Contacts: people who shared their name + number on your cards     */
/*  Owners also get a "People" filter: Everyone (default) / Me / each    */
/*  team member, so contacts from team cards show up for the owner too.  */
/* ------------------------------------------------------------------ */

const DEFAULT_CATEGORIES = BUILT_IN_LABELS;

type SavedItem = SavedCardSummary & { saved_by: string | null }; // null = me
type TeamMember = { id: string; name: string };

function waLink(phone: string) {
  return `https://wa.me/${whatsappDigits(phone) ?? ""}`;
}

function SavedInner() {
  const router = useRouter();
  const params = useSearchParams();
  const { loading: accountLoading, userId, role, employee } = useAccount();
  const isOwner = role === "owner";
  const businessId = isOwner ? userId : employee?.owner_id ?? null;

  type SortOption = "recent" | "az" | "za";

  const [tab, setTab] = useState<"cards" | "contacts">(params.get("tab") === "contacts" ? "contacts" : "cards");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<SortOption>("recent");
  // all (default, so the owner sees contacts from team cards too) | me | <employee id>
  // People filter, kept separately per tab:
  //  - Saved cards: "me" by default (cards you saved yourself)
  //  - Contacts: "all" by default (yours + every team member's card)
  const startTab = params.get("tab") === "contacts" ? "contacts" : "cards";
  const [whoCards, setWhoCards] = useState<string>((startTab === "cards" && params.get("who")) || "me");
  const [whoPeople, setWhoPeople] = useState<string>((startTab === "contacts" && params.get("who")) || "all");
  const who = tab === "cards" ? whoCards : whoPeople;
  const setWho = tab === "cards" ? setWhoCards : setWhoPeople;
  const defaultWho = tab === "cards" ? "me" : "all";
  const [picker, setPicker] = useState<"people" | "label" | "branch" | null>(null);
  const [labelGroups, setLabelGroups] = useState<LabelGroup[]>([]);
  const [managingLabels, setManagingLabels] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [team, setTeam] = useState<TeamMember[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [branchFilter, setBranchFilter] = useState<string>("all"); // all | main | <branch id>

  const [cards, setCards] = useState<SavedItem[]>([]);
  const [cardsLoading, setCardsLoading] = useState(true);
  const [contacts, setContacts] = useState<ContactRow[]>([]);
  const [contactsLoading, setContactsLoading] = useState(true);
  const [contactsFailed, setContactsFailed] = useState(false);
  const [category, setCategory] = useState<string>("All");
  const [savedCardCategory, setSavedCardCategory] = useState<string>("All");
  const [openContact, setOpenContact] = useState<ContactRow | null>(null);
  const [categorizingCard, setCategorizingCard] = useState<SavedItem | null>(null);

  function switchTab(t: "cards" | "contacts") {
    setTab(t);
    setCategory("All");
    setSavedCardCategory("All");
    router.replace(t === "contacts" ? "/dashboard/saved?tab=contacts" : "/dashboard/saved", { scroll: false });
  }

  /* ---------- load saved cards ---------- */
  useEffect(() => {
    if (accountLoading || !userId) return;
    let cancelled = false;
    (async () => {
      const cached = readSavedCache(userId);
      if (cached) {
        setCards(cached.map((c) => ({ ...c, saved_by: null })));
        setCardsLoading(false);
      }
      await flushPendingSaves();
      const supabase = createClient();

      const [mine, teamRes, membersRes] = await Promise.all([
        selectMySavedRows(supabase, userId),
        isOwner ? supabase.rpc("team_saved_cards") : Promise.resolve({ data: [] }),
        isOwner ? supabase.from("employees").select("id, name, user_id").eq("owner_id", userId).order("created_at") : Promise.resolve({ data: [] }),
      ]);
      const mineRows = mine;
      const teamRows = ((teamRes.data ?? []) as {
        employee_id: string; employee_name: string; connected_user_id: string;
        saved_employee_id?: string | null; saved_at: string; category?: string | null;
      }[]) ?? [];
      // Every team member, with or without a login: contacts come in through
      // their cards either way.
      const members = (membersRes.data ?? []) as { id: string; name: string; user_id: string | null }[];
      if (!cancelled) setTeam(members.map((m) => ({ id: m.id, name: m.name })));

      // A saved card is a business's main card or one team member's card.
      const info = await resolveSavedCards(supabase, [
        ...mineRows,
        ...teamRows.map((r) => ({ connected_user_id: r.connected_user_id, employee_id: r.saved_employee_id ?? null })),
      ]);
      const lookup = (ownerId: string, employeeId: string | null | undefined) =>
        info.get(savedKey({ id: ownerId, employee_id: employeeId }));
      const mineItems: SavedItem[] = mineRows
        .map((r) => {
          const c = lookup(r.connected_user_id, r.employee_id);
          return c ? { ...c, saved_at: r.created_at, saved_by: null, category: r.category || null } : null;
        })
        .filter(Boolean) as SavedItem[];
      const teamItems: SavedItem[] = teamRows
        .map((r) => {
          const c = lookup(r.connected_user_id, r.saved_employee_id);
          return c ? { ...c, saved_at: r.saved_at, saved_by: r.employee_id, category: r.category || null } : null;
        })
        .filter(Boolean) as SavedItem[];

      if (cancelled) return;
      writeSavedCache(userId, mineItems);
      setCards([...mineItems, ...teamItems].sort((a, b) => b.saved_at.localeCompare(a.saved_at)));
      setCardsLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [accountLoading, userId, isOwner]);

  /* ---------- branches (owners only), for the contacts branch filter ---------- */
  useEffect(() => {
    if (accountLoading || !userId || !isOwner) return;
    listMyBranches(userId).then((r) => r.ok && setBranches(r.data));
  }, [accountLoading, userId, isOwner]);

  /* ---------- label groups (the business owner's; team members read them) ---------- */
  useEffect(() => {
    if (accountLoading || !businessId) return;
    createClient()
      .from("profiles")
      .select("contact_label_groups")
      .eq("id", businessId)
      .maybeSingle()
      .then(({ data, error }) => {
        // Before migration 20261201 the column doesn't exist: just no groups.
        if (!error) setLabelGroups(cleanLabelGroups((data as { contact_label_groups?: unknown } | null)?.contact_label_groups));
      });
  }, [accountLoading, businessId]);

  /* ---------- load contacts (RLS returns only what this person may see) ---------- */
  useEffect(() => {
    if (accountLoading || !userId) return;
    let cancelled = false;
    const load = async () => {
      if (document.visibilityState !== "visible") return;
      const { data, error } = await createClient()
        .from("contacts")
        .select("*")
        .order("last_seen_at", { ascending: false })
        .limit(1000);
      if (cancelled) return;
      if (error) console.error("[contacts] load failed", error);
      else setContacts((data as ContactRow[] | null) ?? []);
      setContactsFailed(!!error);
      setContactsLoading(false);
    };
    load();
    // Someone may share their details while this screen is open: check again
    // when the owner comes back to it, and every 20 seconds on Contacts.
    const timer = tab === "contacts" ? setInterval(load, 20000) : undefined;
    window.addEventListener("focus", load);
    document.addEventListener("visibilitychange", load);
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener("focus", load);
      document.removeEventListener("visibilitychange", load);
    };
  }, [accountLoading, userId, tab]);

  const teamName = (id: string | null) => team.find((t) => t.id === id)?.name ?? "Team";
  const q = search.trim().toLowerCase();

  const cardCategories = useMemo(() => {
    const set = new Set<string>();
    cards.forEach((c) => {
      if (c.category) set.add(c.category);
    });
    return ["All", ...Array.from(set).sort()];
  }, [cards]);

  const visibleCards = useMemo(() => {
    let list = cards.filter((c) => {
      if (whoCards === "me" && c.saved_by) return false;
      if (whoCards !== "all" && whoCards !== "me" && c.saved_by !== whoCards) return false;
      if (savedCardCategory !== "All" && (c.category || "Uncategorized") !== savedCardCategory) return false;
      if (!q) return true;
      return [c.owner_name, c.business_name, c.job_title, c.category].some((v) => v?.toLowerCase().includes(q));
    });

    if (sortBy === "az") {
      list = [...list].sort((a, b) =>
        (a.owner_name || a.business_name || "").localeCompare(b.owner_name || b.business_name || "")
      );
    } else if (sortBy === "za") {
      list = [...list].sort((a, b) =>
        (b.owner_name || b.business_name || "").localeCompare(a.owner_name || a.business_name || "")
      );
    } else {
      list = [...list].sort((a, b) => b.saved_at.localeCompare(a.saved_at));
    }

    return list;
  }, [cards, whoCards, savedCardCategory, q, sortBy]);

  const whoContacts = useMemo(
    () =>
      contacts.filter((c) => {
        if (isOwner && branchFilter !== "all") {
          if (branchFilter === "main" ? c.branch_id : c.branch_id !== branchFilter) return false;
        }
        if (!isOwner || whoPeople === "all") return true;
        if (whoPeople === "me") return !c.employee_id;
        return c.employee_id === whoPeople;
      }),
    [contacts, whoPeople, isOwner, branchFilter]
  );
  const categories = useMemo(() => {
    const set = new Set<string>(whoContacts.map((c) => c.category));
    return ["All", ...Array.from(set).sort((a, b) => (a === "New" ? -1 : b === "New" ? 1 : a.localeCompare(b)))];
  }, [whoContacts]);

  const visibleContacts = useMemo(() => {
    let list = whoContacts.filter((c) => {
      if (!matchesLabelFilter(c.category, category, labelGroups)) return false;
      if (!q) return true;
      return [c.name, c.phone, c.email, c.category, c.note].some((v) => v?.toLowerCase().includes(q));
    });

    if (sortBy === "az") {
      list = [...list].sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    } else if (sortBy === "za") {
      list = [...list].sort((a, b) => (b.name || "").localeCompare(a.name || ""));
    } else {
      list = [...list].sort((a, b) =>
        (b.last_seen_at || b.created_at).localeCompare(a.last_seen_at || a.created_at)
      );
    }

    return list;
  }, [whoContacts, category, q, sortBy, labelGroups]);

  async function updateSavedCardCategory(card: SavedItem, cat: string) {
    const formatted = cat.trim() || null;
    const key = savedKey(card);
    const same = (c: SavedItem) => savedKey(c) === key && c.saved_by === card.saved_by;
    setCards((prev) => prev.map((c) => (same(c) ? { ...c, category: formatted } : c)));
    setCategorizingCard(null);

    const supabase = createClient();
    await supabase.rpc("update_saved_card_category", {
      p_connected_user_id: card.id,
      p_category: formatted ?? "",
      ...(card.employee_id ? { p_employee_id: card.employee_id } : {}),
    } as never);

    if (userId) {
      const updated = cards.filter((c) => !c.saved_by).map((c) => (same(c) ? { ...c, category: formatted } : c));
      writeSavedCache(userId, updated);
    }
  }

  /**
   * Saves a change to a contact. The screen updates straight away; returns
   * false if the database refused it, so the caller can say so.
   */
  async function updateContact(
    id: string,
    patch: Partial<Pick<ContactRow, "category" | "note" | "name" | "phone" | "email" | "card_front_path" | "card_back_path">>
  ): Promise<boolean> {
    const apply = (p: Partial<ContactRow>) => {
      setContacts((prev) => prev.map((c) => (c.id === id ? { ...c, ...p } : c)));
      setOpenContact((c) => (c && c.id === id ? { ...c, ...p } : c));
    };
    apply(patch);

    const dbPatch: Record<string, string | null> = {};
    if (patch.name !== undefined) dbPatch.name = patch.name;
    if (patch.phone !== undefined) dbPatch.phone = patch.phone;
    if (patch.email !== undefined) dbPatch.email = patch.email;
    if (patch.category !== undefined) dbPatch.category = patch.category;
    if (patch.note !== undefined) dbPatch.note = patch.note;
    if (Object.keys(dbPatch).length === 0) return true;
    setSaveError(null);

    const supabase = createClient();
    // update_contact_fields (migration 20261201) works for the owner and for
    // the team member whose card it was.
    const rpc = await supabase.rpc("update_contact_fields", { p_contact_id: id, p_patch: dbPatch } as never);
    if (!rpc.error) {
      const row = rpc.data as Partial<ContactRow> | null;
      if (row) apply({ name: row.name, phone: row.phone, email: row.email }); // server tidies the number format
      return true;
    }
    const missing = rpc.error.code === "PGRST202" || /update_contact_fields/i.test(rpc.error.message ?? "");
    if (!missing) {
      console.error("[contacts] save failed", rpc.error);
      setSaveError("Couldn't save a change to a contact. Check your internet and try again.");
      return false;
    }
    // Database not updated yet: save directly (works for the owner).
    const { data, error } = await supabase
      .from("contacts")
      .update(dbPatch as never)
      .eq("id", id)
      .select("name, phone, email")
      .maybeSingle();
    if (error || !data) {
      console.error("[contacts] save failed", error);
      setSaveError("Couldn't save a change to a contact. Check your internet and try again.");
      return false;
    }
    apply(data as Partial<ContactRow>);
    return true;
  }

  /** Rename a label on every contact ("" = delete it; contacts go back to New). */
  async function renameLabel(oldLabel: string, newLabel: string): Promise<string | null> {
    const { error } = await createClient().rpc("rename_contact_label", { p_old: oldLabel, p_new: newLabel } as never);
    if (error) {
      if (error.code === "PGRST202" || /rename_contact_label/i.test(error.message ?? "")) {
        return "Labels can't be renamed until the latest database update (20261201) is run.";
      }
      return "Couldn't change the label. Please try again.";
    }
    const next = newLabel || "New";
    setContacts((prev) => prev.map((c) => (c.category === oldLabel ? { ...c, category: next } : c)));
    if (category === oldLabel) setCategory(newLabel ? next : "All");
    // Keep groups pointing at the new name.
    const renamedGroups = labelGroups.map((g) => ({
      ...g,
      labels: Array.from(new Set(g.labels.flatMap((l) => (l === oldLabel ? (newLabel ? [next] : []) : [l])))),
    }));
    if (JSON.stringify(renamedGroups) !== JSON.stringify(labelGroups)) await saveLabelGroups(renamedGroups);
    return null;
  }

  async function saveLabelGroups(groups: LabelGroup[]): Promise<string | null> {
    if (!isOwner || !userId) return "Only the business owner can change label groups.";
    const { error } = await createClient()
      .from("profiles")
      .update({ contact_label_groups: groups } as never)
      .eq("id", userId);
    if (error) {
      console.error("[contacts] label groups", error);
      return /contact_label_groups/i.test(error.message ?? "")
        ? "Label groups need the latest database update (20261201)."
        : "Couldn't save the groups. Please try again.";
    }
    setLabelGroups(groups);
    if (category.startsWith("group:") && !groups.some((g) => `group:${g.id}` === category)) setCategory("All");
    return null;
  }
  async function deleteContact(id: string) {
    const gone = contacts.find((c) => c.id === id);
    setContacts((prev) => prev.filter((c) => c.id !== id));
    setOpenContact(null);
    await createClient().from("contacts").delete().eq("id", id);
    if (gone) deleteCardPhotos([gone.card_front_path, gone.card_back_path]).catch(() => {});
  }

  const showWho = isOwner && team.length > 0;
  const showBranches = isOwner && tab === "contacts" && branches.length > 0;
  const branchName = (id: string | null | undefined) => (id ? branches.find((b) => b.id === id)?.name ?? null : null);
  const myCardCount = cards.filter((c) => !c.saved_by).length;

  /* ---------- filter buttons: People · Label · Branch ---------- */
  const allLabels = useMemo(
    () => Array.from(new Set([...DEFAULT_CATEGORIES, ...contacts.map((c) => c.category)])),
    [contacts]
  );
  const labelCounts = useMemo(() => {
    const m: Record<string, number> = {};
    contacts.forEach((c) => (m[c.category] = (m[c.category] ?? 0) + 1));
    return m;
  }, [contacts]);

  const whoLabel = (w: string) =>
    w === "all" ? "Everyone" : w === "me" ? (tab === "cards" ? "Saved by me" : "My card") : teamName(w);
  const peopleSections: PickerSection[] = (() => {
    const inTab = (w: string) =>
      tab === "cards"
        ? cards.filter((c) => (w === "all" ? true : w === "me" ? !c.saved_by : c.saved_by === w)).length
        : contacts.filter((c) => (w === "all" ? true : w === "me" ? !c.employee_id : c.employee_id === w)).length;
    return [
      {
        options: [
          { value: "all", label: "Everyone", hint: "You and your whole team", count: inTab("all") },
          { value: "me", label: whoLabel("me"), count: inTab("me") },
        ],
      },
      {
        title: "Team",
        options: team.map((t) => ({ value: t.id, label: t.name, count: inTab(t.id), lead: <Avatar name={t.name} size={24} /> })),
      },
    ];
  })();

  const labelSections: PickerSection[] =
    tab === "cards"
      ? [
          {
            options: cardCategories.map((c) => ({
              value: c,
              label: c === "All" ? "All labels" : c,
              lead: c === "All" ? undefined : <Dot category={c} />,
              count: c === "All" ? cards.length : cards.filter((x) => x.category === c).length,
            })),
          },
        ]
      : (() => {
          const used = categories.filter((c) => c !== "All");
          const countIn = (pred: (l: string) => boolean) => whoContacts.filter((c) => pred(c.category)).length;
          // One section per group: "All <group>", then each of its labels,
          // so you can pick the whole group or one label inside it.
          const inGroup = new Set(labelGroups.flatMap((g) => g.labels));
          return [
            { options: [{ value: "All", label: "All labels", count: whoContacts.length }] },
            ...labelGroups.map((g) => ({
              title: g.name,
              options: [
                {
                  value: `group:${g.id}`,
                  label: `All ${g.name}`,
                  hint: g.labels.length ? undefined : "No labels in this group yet",
                  count: countIn((l) => g.labels.includes(l)),
                },
                ...g.labels.map((l) => ({
                  value: l,
                  label: l,
                  lead: <span className="ml-3"><Dot category={l} /></span>,
                  count: countIn((x) => x === l),
                })),
              ],
            })),
            {
              title: labelGroups.length ? "Other labels" : undefined,
              options: used
                .filter((l) => !inGroup.has(l))
                .map((l) => ({ value: l, label: l, lead: <Dot category={l} />, count: countIn((x) => x === l) })),
            },
          ];
        })();

  const branchSections: PickerSection[] = [
    {
      options: [
        { value: "all", label: "All branches" },
        { value: "main", label: "Main office" },
        ...branches.map((b) => ({ value: b.id, label: b.name })),
      ],
    },
  ];
  const branchLabel = branchFilter === "all" ? "All" : branchFilter === "main" ? "Main office" : branchName(branchFilter) ?? "Branch";

  const labelValue = tab === "cards" ? savedCardCategory : category;
  // The group being looked at: chosen as a whole, or one of its labels chosen.
  const activeGroup =
    labelGroups.find((g) => category === `group:${g.id}`) ??
    labelGroups.find((g) => g.labels.includes(category)) ??
    null;
  const showLabelFilter = tab === "cards" ? cardCategories.length > 2 : contacts.length > 0;
  const anyFilter = (showWho && who !== defaultWho) || labelValue !== "All" || (showBranches && branchFilter !== "all");
  function clearFilters() {
    setWho(defaultWho);
    setCategory("All");
    setSavedCardCategory("All");
    setBranchFilter("all");
  }

  return (
    <div className="mx-auto max-w-lg px-4 pb-8 pt-5">
      <div className="mb-4 px-1">
        <h1 className="text-[22px] font-semibold tracking-[-0.02em]">Saved</h1>
        <p className="mt-0.5 text-[13px] text-[var(--muted-foreground)]">
          {tab === "cards" ? "Namma Info cards you have tapped or scanned" : "People who shared their details on your card"}
        </p>
      </div>

      {/* Tabs */}
      <div role="tablist" className="mb-4 flex gap-6 border-b border-[var(--border)] px-1">
        {(
          [
            ["cards", "Saved cards", isOwner && whoCards === "all" ? cards.length : myCardCount],
            ["contacts", "Contacts", contacts.length],
          ] as const
        ).map(([t, label, n]) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => switchTab(t)}
            className={`-mb-px flex items-center gap-1.5 border-b-2 pb-2.5 text-sm font-medium transition-colors ${
              tab === t
                ? "border-[var(--foreground)] text-[var(--foreground)]"
                : "border-transparent text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            {label}
            <span className="tabular-nums text-xs font-normal text-[var(--muted-foreground)]">{n}</span>
          </button>
        ))}
      </div>

      {saveError && (
        <div role="alert" className="mb-3 flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
          <AlertCircle size={14} className="mt-px shrink-0" />
          <span className="flex-1">{saveError}</span>
          <button type="button" onClick={() => setSaveError(null)} className="font-medium underline">
            OK
          </button>
        </div>
      )}

      {/* Search & Sort */}
      <div className="mb-3 flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted-foreground)]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={tab === "cards" ? "Search by name or business" : "Search by name, number or category"}
            className="h-10 w-full rounded-lg border border-[var(--border)] bg-[var(--card)] pl-9 pr-3 text-sm outline-none transition placeholder:text-[var(--muted-foreground)] focus:border-[var(--muted-foreground)]"
          />
        </div>
        <div className="relative shrink-0">
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortOption)}
            aria-label="Sort list"
            className="h-10 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 text-xs font-medium text-[var(--foreground)] outline-none transition focus:border-[var(--muted-foreground)] cursor-pointer"
          >
            <option value="recent">Recently Added</option>
            <option value="az">A – Z</option>
            <option value="za">Z – A</option>
          </select>
        </div>
      </div>

      {/* Filters */}
      {(showWho || showBranches || showLabelFilter) && (
        <FilterRow>
          {showWho && (
            <FilterButton label="People" value={whoLabel(who)} active={who !== defaultWho} onClick={() => setPicker("people")} />
          )}
          {showLabelFilter && (
            <FilterButton
              label="Label"
              value={labelValue === "All" ? "All" : tab === "cards" ? labelValue : labelFilterName(labelValue, labelGroups)}
              active={labelValue !== "All"}
              onClick={() => setPicker("label")}
            />
          )}
          {showBranches && (
            <FilterButton label="Branch" value={branchLabel} active={branchFilter !== "all"} onClick={() => setPicker("branch")} />
          )}
          {anyFilter && <ClearFilters onClick={clearFilters} />}
        </FilterRow>
      )}

      {/* Inside a group: narrow down to one of its labels. */}
      {tab === "contacts" && activeGroup && (
        <FilterRow>
          <span className="shrink-0 text-[11px] font-medium text-[var(--muted-foreground)]">{activeGroup.name}:</span>
          <Chip active={category === `group:${activeGroup.id}`} onClick={() => setCategory(`group:${activeGroup.id}`)}>
            All
          </Chip>
          {activeGroup.labels.map((l) => (
            <Chip key={l} active={category === l} onClick={() => setCategory(l)}>
              <Dot category={l} />
              {l}
              <span className="tabular-nums opacity-60">{whoContacts.filter((c) => c.category === l).length}</span>
            </Chip>
          ))}
        </FilterRow>
      )}

      {picker === "people" && (
        <PickerSheet title={tab === "cards" ? "Show cards saved by" : "Show contacts from"}sections={peopleSections} value={who} onPick={setWho} onClose={() => setPicker(null)} />
      )}
      {picker === "label" && (
        <PickerSheet
          title="Filter by label"
          sections={labelSections}
          value={labelValue}
          onPick={tab === "cards" ? setSavedCardCategory : setCategory}
          onClose={() => setPicker(null)}
          footer={
            tab === "contacts" ? (
              <button
                type="button"
                onClick={() => {
                  setPicker(null);
                  setManagingLabels(true);
                }}
                className="flex h-10 w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--border)] text-sm font-medium transition hover:bg-[var(--muted)]"
              >
                <Settings2 size={15} /> {isOwner ? "Edit labels & groups" : "See label groups"}
              </button>
            ) : undefined
          }
        />
      )}
      {picker === "branch" && (
        <PickerSheet title="Branch" sections={branchSections} value={branchFilter} onPick={setBranchFilter} onClose={() => setPicker(null)} />
      )}
      {managingLabels && (
        <LabelManager
          labels={allLabels}
          counts={labelCounts}
          groups={labelGroups}
          canEdit={isOwner}
          onRename={renameLabel}
          onSaveGroups={saveLabelGroups}
          onClose={() => setManagingLabels(false)}
        />
      )}

      {tab === "cards" ? (
        cardsLoading ? (
          <Skeletons />
        ) : visibleCards.length === 0 ? (
          <Empty
            icon={<Bookmark size={18} />}
            title={search ? "No matching cards" : "No saved cards yet"}
            text={search ? "Try a different name." : "Cards you tap or scan are saved here automatically."}
          />
        ) : (
          <ul className="divide-y divide-[var(--border)] overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--card)]">
            {visibleCards.map((p) => (
              <li key={`${savedKey(p)}-${p.saved_by ?? "me"}`} className="flex items-center gap-1 pr-1.5 transition hover:bg-[var(--muted)]">
                <button
                  type="button"
                  onClick={() => {
                    const slug = p.username || p.slug;
                    const href = p.href ?? (slug ? `/${slug}` : null);
                    if (href) router.push(href);
                  }}
                  className="flex min-w-0 flex-1 items-center gap-3 px-3.5 py-3 text-left"
                >
                  <Avatar name={p.owner_name || p.business_name} src={p.logo_url || p.avatar_url} size={40} shape="rounded" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[15px] font-medium">{p.owner_name || p.business_name || "Unknown"}</p>
                    <p className="truncate text-[13px] text-[var(--muted-foreground)]">
                      {[p.job_title, p.owner_name ? p.business_name : null].filter(Boolean).join(" · ") || "Namma Info card"}
                    </p>
                    {p.category && (
                      <p className="mt-0.5 flex items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
                        <Dot category={p.category} />
                        <span className="text-[var(--foreground)] font-medium">{p.category}</span>
                      </p>
                    )}
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-xs tabular-nums text-[var(--muted-foreground)]">{formatDistanceToNow(p.saved_at)}</p>
                    {p.saved_by && (
                      <p className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">by {teamName(p.saved_by).split(" ")[0]}</p>
                    )}
                  </div>
                  <ChevronRight size={16} className="shrink-0 text-[var(--muted-foreground)]" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setCategorizingCard(p);
                  }}
                  aria-label="Add or change category"
                  title="Add or change category"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[var(--muted-foreground)] transition hover:bg-[var(--background)] hover:text-[var(--foreground)] cursor-pointer"
                >
                  <MoreVertical size={16} />
                </button>
              </li>
            ))}
          </ul>
        )
      ) : contactsLoading ? (
        <Skeletons />
      ) : contactsFailed && contacts.length === 0 ? (
        <Empty
          icon={<AlertCircle size={18} />}
          title="Couldn't load your contacts"
          text="Check your internet. We'll keep trying while this screen is open."
        />
      ) : visibleContacts.length === 0 ? (
        <Empty
          icon={<UserRound size={18} />}
          title={search || category !== "All" ? "No matching contacts" : "No contacts yet"}
          text={
            search || category !== "All"
              ? "Try a different search or category."
              : "When someone opens your card and shares their details, they show up here."
          }
        />
      ) : (
        <ul className="divide-y divide-[var(--border)] overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--card)]">
          {visibleContacts.map((c) => (
            <li key={c.id} className="flex items-center gap-3 px-3.5 py-3">
              <button type="button" onClick={() => setOpenContact(c)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                <Avatar name={c.name} size={40} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="flex min-w-0 items-center gap-1.5 text-[15px] font-medium">
                      <span className="truncate">{c.name}</span>
                      {c.card_front_path && (
                        <IdCard size={14} aria-label="Has business card photo" className="shrink-0 text-[var(--muted-foreground)]" />
                      )}
                    </p>
                    <span className="shrink-0 text-xs tabular-nums text-[var(--muted-foreground)]">{formatDistanceToNow(c.last_seen_at)}</span>
                  </div>
                  <p className="truncate text-[13px] tabular-nums text-[var(--muted-foreground)]">{formatPhone(c.phone) || c.email || "Business card photo"}</p>
                  <p className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-[var(--muted-foreground)]">
                    <Dot category={c.category} />
                    <span className="text-[var(--foreground)]">{c.category}</span>
                    {isOwner && c.employee_id && <span>· via {teamName(c.employee_id).split(" ")[0]}</span>}
                    {isOwner && branchName(c.branch_id) && <span className="truncate">· {branchName(c.branch_id)}</span>}
                    {c.visits > 1 && <span>· {c.visits} visits</span>}
                  </p>
                </div>
              </button>
              {c.phone ? (
                <a href={telHref(c.phone)} aria-label={`Call ${c.name}`} className={iconBtn}>
                  <Phone size={16} />
                </a>
              ) : c.email ? (
                <a href={`mailto:${c.email}`} aria-label={`Email ${c.name}`} className={iconBtn}>
                  <Mail size={16} />
                </a>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {openContact && (
        <ContactSheet
          contact={openContact}
          viaName={isOwner && openContact.employee_id ? teamName(openContact.employee_id) : null}
          allCategories={allLabels}
          labelGroups={labelGroups}
          onEditLabels={() => setManagingLabels(true)}
          onClose={() => setOpenContact(null)}
          onCategory={(cat) => updateContact(openContact.id, { category: cat })}
          onNote={(note) => updateContact(openContact.id, { note })}
          onDetails={(d) => updateContact(openContact.id, d)}
          onPhotosUpdated={(photos) => updateContact(openContact.id, photos)}
          onDelete={() => deleteContact(openContact.id)}
        />
      )}

      {categorizingCard && (
        <SavedCardCategorySheet
          card={categorizingCard}
          allCategories={cardCategories.filter((c) => c !== "All")}
          onClose={() => setCategorizingCard(null)}
          onSave={(cat) => updateSavedCardCategory(categorizingCard, cat)}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Pieces                                                              */
/* ------------------------------------------------------------------ */

const iconBtn =
  "flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--border)] text-[var(--foreground)] transition hover:bg-[var(--muted)] active:scale-95";

const CATEGORY_COLORS: Record<string, string> = {
  New: "bg-sky-500",
  Customer: "bg-emerald-500",
  Lead: "bg-amber-500",
  Supplier: "bg-violet-500",
  Partner: "bg-indigo-500",
  Personal: "bg-rose-500",
};

function Dot({ category }: { category: string }) {
  return <span aria-hidden className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${CATEGORY_COLORS[category] ?? "bg-[var(--muted-foreground)]"}`} />;
}

function formatPhone(phone: string | null) {
  return phone ? displayPhone(phone) : null;
}

function FilterRow({ children }: { children: React.ReactNode }) {
  return <div className="-mx-4 mb-4 flex items-center gap-1.5 overflow-x-auto px-4 pb-0.5 scrollbar-hide">{children}</div>;
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition ${
        active
          ? "border-[var(--foreground)] bg-[var(--foreground)] text-[var(--background)]"
          : "border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
      }`}
    >
      {children}
    </button>
  );
}

function NoteStatus({ status, onRetry }: { status: NoteSaveStatus; onRetry: () => void }) {
  if (status === "saving")
    return (
      <span role="status" className="flex items-center gap-1 text-[11px] text-[var(--muted-foreground)]">
        <Loader2 size={11} className="animate-spin" /> Saving…
      </span>
    );
  if (status === "saved")
    return (
      <span role="status" className="flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400">
        <Check size={11} /> Saved
      </span>
    );
  if (status === "error")
    return (
      <button type="button" onClick={onRetry} className="flex items-center gap-1 text-[11px] font-medium text-red-600 dark:text-red-400">
        <AlertCircle size={11} /> Couldn&apos;t save. Tap to retry
      </button>
    );
  return null;
}

function ContactSheet({
  contact,
  viaName,
  allCategories,
  labelGroups,
  onEditLabels,
  onClose,
  onCategory,
  onNote,
  onDetails,
  onPhotosUpdated,
  onDelete,
}: {
  contact: ContactRow;
  viaName: string | null;
  allCategories: string[];
  labelGroups: LabelGroup[];
  onEditLabels: () => void;
  onClose: () => void;
  onCategory: (c: string) => void;
  onNote: (n: string | null) => Promise<boolean>;
  onDetails: (d: { name: string; phone: string | null; email: string | null }) => void;
  onPhotosUpdated: (p: { card_front_path: string | null; card_back_path: string | null }) => void;
  onDelete: () => void;
}) {
  const noDetails = !contact.phone && !contact.email;
  const [editing, setEditing] = useState(noDetails); // card-only contacts: type in from the photo
  const [eName, setEName] = useState(contact.name === "Business card" ? "" : contact.name);
  const [ePhone, setEPhone] = useState(contact.phone ?? "");
  const [eEmail, setEEmail] = useState(contact.email ?? "");
  const [eError, setEError] = useState<string | null>(null);

  const [showPhotoModal, setShowPhotoModal] = useState(false);
  const [greeting, setGreeting] = useState(false);

  function saveDetails() {
    const name = eName.trim();
    const digits = ePhone.replace(/[^0-9]/g, "");
    const email = eEmail.trim();
    const intl = digits ? formatPhoneIntl(ePhone) : null;
    if (digits && !intl) return setEError("Check the mobile number and its country.");
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return setEError("Check the email address.");
    if (!digits && !email && !contact.card_front_path) return setEError("Add a mobile number or email.");
    setEError(null);
    onDetails({ name: name || contact.name, phone: intl, email: email || null });
    setEditing(false);
  }

  const [adding, setAdding] = useState(false);
  const [newCat, setNewCat] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const notes = useNoteAutosave(contact.note ?? "", onNote);

  function close() {
    notes.flush();
    onClose();
  }
  function addCategory() {
    const c = tidyLabel(newCat);
    if (!c) return;
    onCategory(c);
    setAdding(false);
    setNewCat("");
  }
  const { sections: labelSections, rest: otherLabels } = groupLabels(allCategories, labelGroups);

  const meta = [
    viaName ? `Opened ${viaName.split(" ")[0]}'s card` : "Opened your card",
    formatDistanceToNow(contact.created_at),
    contact.visits > 1 ? `${contact.visits} visits` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Sheet title={contact.name} description={meta} onClose={close}>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {contact.phone && (
          <a href={telHref(contact.phone)} className={actionBtn}>
            <Phone size={17} /> Call
          </a>
        )}
        {contact.phone && (
          <a href={waLink(contact.phone)} target="_blank" rel="noopener noreferrer" className={actionBtn}>
            <MessageCircle size={17} /> WhatsApp
          </a>
        )}
        <button
          type="button"
          onClick={() => saveContactFromUrl(`/api/vcard/contact/${contact.id}`, `${contact.name || "contact"}.vcf`)}
          className={actionBtn}
        >
          <UserPlus size={17} /> Add to Contacts
        </button>
        {contact.phone && (
          <button type="button" onClick={() => setGreeting(true)} className={`${actionBtn} px-2 text-center`}>
            <HeartHandshake size={17} />
            <span className="leading-tight">Greet {(contact.name || "them").split(" ")[0]} on WhatsApp</span>
          </button>
        )}
      </div>
      {greeting && <GreetSheet contact={contact} onClose={() => setGreeting(false)} />}

      {/* Business Card Section */}
      <div className="mt-4">
        <p className="mb-2 text-[13px] font-medium text-[var(--foreground)]">Business card</p>

        {(contact.card_front_path || contact.card_back_path) ? (
          <CardPhotos
            front={contact.card_front_path}
            back={contact.card_back_path}
            onEdit={() => setShowPhotoModal(true)}
          />
        ) : (
          <button
            type="button"
            onClick={() => setShowPhotoModal(true)}
            className="flex w-full flex-col items-center justify-center gap-1.5 rounded-[5px] border border-dashed border-[var(--border)] p-4 text-center hover:border-[var(--muted-foreground)] hover:bg-[var(--muted)]/20 transition cursor-pointer bg-[var(--card)]"
          >
            <Camera size={18} className="text-[var(--muted-foreground)]" />
            <span className="text-xs font-medium text-[var(--foreground)]">
              Add business card photo
            </span>
            <span className="text-[11px] text-[var(--muted-foreground)]">
              Take a photo or upload the front & back of their card
            </span>
          </button>
        )}
      </div>

      {showPhotoModal && (
        <EditBusinessCardModal
          contactId={contact.id}
          contactName={contact.name}
          frontPath={contact.card_front_path}
          backPath={contact.card_back_path}
          onClose={() => setShowPhotoModal(false)}
          onUpdated={(p) => {
            onPhotosUpdated(p);
          }}
        />
      )}

      {editing ? (
        <div className="mt-4 rounded-lg border border-[var(--border)] p-3">
          {noDetails && (
            <p className="mb-3 text-xs text-[var(--muted-foreground)]">Type in the details from the card so you can call or WhatsApp them.</p>
          )}
          <label className="block">
            <span className={ui.label}>Name</span>
            <input value={eName} onChange={(e) => setEName(e.target.value)} placeholder="Full name" className={ui.input} />
          </label>
          <label className="mt-3 block">
            <span className={ui.label}>Mobile number</span>
            <PhoneInput
              value={ePhone}
              onChange={setEPhone}
              className="h-11 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--card)] focus-within:border-[var(--muted-foreground)]"
              countryClassName="border-r border-[var(--border)] bg-[var(--muted)] pr-2.5"
              inputClassName="px-3 text-[15px] text-[var(--foreground)] placeholder:text-[var(--muted-foreground)]"
            />
          </label>
          {(!contact.phone && contact.email) ? (
          <label className="mt-3 block">
            <span className={ui.label}>Email</span>
            <input value={eEmail} onChange={(e) => setEEmail(e.target.value)} inputMode="email" placeholder="name@company.com" className={ui.input} />
          </label>
          ) : null}
          {eError && <p className={ui.error}>{eError}</p>}
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={saveDetails} className={`${ui.primary} !h-10 flex-1 !text-sm`}>
              Save details
            </button>
            {!noDetails && (
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="h-10 rounded-lg border border-[var(--border)] px-3 text-sm font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              >
                Cancel
              </button>
            )}
          </div>
        </div>
      ) : (
      <>
      <dl className="mt-4 divide-y divide-[var(--border)] rounded-lg border border-[var(--border)] text-sm">
        {contact.phone && (
          <div className="flex items-center justify-between px-3 py-2.5">
            <dt className="text-[var(--muted-foreground)]">Mobile</dt>
            <dd className="tabular-nums">{formatPhone(contact.phone)}</dd>
          </div>
        )}
        {/* Email only for contacts who shared no number (their only way to reach them). */}
        {contact.email && !contact.phone && (
          <div className="flex items-center justify-between gap-4 px-3 py-2.5">
            <dt className="text-[var(--muted-foreground)]">Email</dt>
            <dd className="truncate">{contact.email}</dd>
          </div>
        )}
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="flex w-full items-center gap-1.5 px-3 py-2.5 text-left text-[13px] font-medium text-[var(--muted-foreground)] transition hover:text-[var(--foreground)]"
        >
          <Pencil size={13} /> Edit details
        </button>
      </dl>
      </>
      )}

      <div className="mb-2 mt-5 flex items-center justify-between">
        <p className="text-[13px] font-medium">Label</p>
        <button
          type="button"
          onClick={onEditLabels}
          className="flex items-center gap-1 text-xs font-medium text-[var(--muted-foreground)] transition hover:text-[var(--foreground)]"
        >
          <Settings2 size={12} /> Edit labels
        </button>
      </div>
      {labelSections.map((s) => (
        <div key={s.id} className="mb-2.5">
          <p className="mb-1 text-[11px] font-medium text-[var(--muted-foreground)]">{s.name}</p>
          <div className="flex flex-wrap gap-1.5">
            {s.labels.map((c) => (
              <Chip key={c} active={contact.category === c} onClick={() => onCategory(c)}>
                <Dot category={c} />
                {c}
              </Chip>
            ))}
          </div>
        </div>
      ))}
      {labelSections.length > 0 && otherLabels.length > 0 && (
        <p className="mb-1 text-[11px] font-medium text-[var(--muted-foreground)]">Other labels</p>
      )}
      <div className="flex flex-wrap gap-1.5">
        {otherLabels.map((c) => (
          <Chip key={c} active={contact.category === c} onClick={() => onCategory(c)}>
            <Dot category={c} />
            {c}
          </Chip>
        ))}
        {adding ? (
          <span className="flex items-center gap-1.5">
            <input
              autoFocus
              value={newCat}
              onChange={(e) => setNewCat(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && addCategory()}
              placeholder="Label name"
              maxLength={24}
              className="h-7 w-32 rounded-md border border-[var(--border)] bg-[var(--card)] px-2 text-xs outline-none focus:border-[var(--muted-foreground)]"
            />
            <button type="button" onClick={addCategory} className="h-7 rounded-md bg-[var(--foreground)] px-2.5 text-xs font-medium text-[var(--background)]">
              Add
            </button>
          </span>
        ) : (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="flex h-7 items-center gap-1 rounded-md border border-dashed border-[var(--border)] px-2.5 text-xs font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
          >
            <Plus size={12} /> New label
          </button>
        )}
      </div>

      <div className="mt-5">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <label htmlFor="contact-note" className="text-[13px] font-medium">
            Note
          </label>
          <NoteStatus status={notes.status} onRetry={notes.save} />
        </div>
        <textarea
          id="contact-note"
          value={notes.value}
          onChange={(e) => notes.setValue(e.target.value)}
          onBlur={notes.flush}
          rows={3}
          maxLength={500}
          placeholder="Add a note, e.g. asked for a quote for 50 units"
          className="w-full resize-none rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2.5 text-sm outline-none transition placeholder:text-[var(--muted-foreground)] focus:border-[var(--muted-foreground)]"
        />
        {notes.dirty && (
          <div className="mt-1.5 flex justify-end">
            <button
              type="button"
              // mousedown: save before the textarea blur moves focus
              onMouseDown={(e) => e.preventDefault()}
              onClick={notes.save}
              className="flex h-8 items-center gap-1.5 rounded-md bg-[var(--primary)] px-3 text-xs font-semibold text-[var(--primary-foreground)] transition hover:opacity-90"
            >
              <Check size={13} /> Save note
            </button>
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={() => (confirmDelete ? onDelete() : setConfirmDelete(true))}
        className={`mt-4 inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-[13px] font-medium transition ${
          confirmDelete ? "bg-red-500/10 text-red-600 dark:text-red-400" : "text-[var(--muted-foreground)] hover:text-red-600"
        }`}
      >
        <Trash2 size={14} /> {confirmDelete ? "Confirm delete" : "Delete contact"}
      </button>
    </Sheet>
  );
}

function EditBusinessCardModal({
  contactId,
  contactName,
  frontPath: initialFrontPath,
  backPath: initialBackPath,
  onClose,
  onUpdated,
}: {
  contactId: string;
  contactName: string;
  frontPath: string | null;
  backPath: string | null;
  onClose: () => void;
  onUpdated: (p: { card_front_path: string | null; card_back_path: string | null }) => void;
}) {
  const [frontPath, setFrontPath] = useState(initialFrontPath);
  const [backPath, setBackPath] = useState(initialBackPath);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<{ side: "front" | "back"; step: "preparing" | "uploading" } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const paths = [frontPath, backPath].filter((p): p is string => !!p);
    if (paths.length) {
      getCardPhotoUrls(paths).then(setUrls).catch(() => {});
    }
  }, [frontPath, backPath]);

  const handleUpload = useCallback(
    async (file: File, side: "front" | "back") => {
      setError(null);
      if (file.type && !file.type.startsWith("image/")) {
        setError("Please choose a photo (JPG, PNG, WebP or HEIC).");
        return;
      }
      setBusy({ side, step: "preparing" });
      try {
        // Phone camera photos are 3-5 MB; shrink to a sharp ~150 KB WebP first.
        let compressed;
        try {
          compressed = await compressCardPhoto(file);
        } catch {
          throw new Error("This photo couldn't be opened. Try taking it again, or choose a JPG or PNG.");
        }
        setBusy({ side, step: "uploading" });
        const formData = new FormData();
        formData.append(side, compressed.blob, `${side}.${compressed.format === "webp" ? "webp" : "jpg"}`);
        const res = await fetch(`/api/contacts/${contactId}/photos`, { method: "POST", body: formData });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Couldn't upload the photo. Please try again.");
        setFrontPath(data.card_front_path);
        setBackPath(data.card_back_path);
        onUpdated({ card_front_path: data.card_front_path, card_back_path: data.card_back_path });
      } catch (err) {
        setError(err instanceof Error ? err.message : "Couldn't upload the photo. Please try again.");
      } finally {
        setBusy(null);
      }
    },
    [contactId, onUpdated]
  );

  return (
    <Sheet
      title="Business card photos"
      description={`Front and back of ${contactName}'s visiting card`}
      zIndex={100}
      onClose={busy ? undefined : onClose}
      footer={
        <button type="button" onClick={onClose} disabled={!!busy} className={ui.primary}>
          Done
        </button>
      }
    >
      <div className="space-y-4">
        {error && (
          <p role="alert" className="rounded-[5px] border border-rose-500/20 bg-rose-500/10 p-2.5 text-xs text-rose-600 dark:text-rose-400">
            {error}
          </p>
        )}
        <CardSide
          title="Front side"
          side="front"
          path={frontPath}
          url={frontPath ? urls[frontPath] : null}
          busy={busy}
          onFile={handleUpload}
        />
        <CardSide
          title="Back side (optional)"
          side="back"
          path={backPath}
          url={backPath ? urls[backPath] : null}
          busy={busy}
          onFile={handleUpload}
        />
        <p className="text-center text-[11px] text-[var(--muted-foreground)]">
          Photos are shrunk to a small, sharp WebP before upload and kept private.
        </p>
      </div>
    </Sheet>
  );
}

/** One side of the card: preview plus "Take photo" (camera) and "Upload" (gallery / files). */
function CardSide({
  title,
  side,
  path,
  url,
  busy,
  onFile,
}: {
  title: string;
  side: "front" | "back";
  path: string | null;
  url: string | null;
  busy: { side: "front" | "back"; step: "preparing" | "uploading" } | null;
  onFile: (file: File, side: "front" | "back") => void;
}) {
  const cameraRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const mine = busy?.side === side;
  const pick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (f) onFile(f, side);
  };

  return (
    <div className="space-y-2.5 rounded-[5px] border border-[var(--border)] bg-[var(--card)] p-3.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">{title}</span>
        {path && (
          <span className="rounded-[4px] border border-[var(--border)] bg-[var(--background)] px-1.5 py-0.5 text-[10px] font-medium">Added</span>
        )}
      </div>

      <div className="relative flex aspect-[1.7] w-full items-center justify-center overflow-hidden rounded-[5px] border border-dashed border-[var(--border)] bg-[var(--muted)]/40">
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt={`${title} of business card`} className="h-full w-full object-cover" />
        ) : (
          !mine && (
            <span className="flex flex-col items-center gap-1 text-[var(--muted-foreground)]">
              <IdCard size={22} />
              <span className="text-[11px]">No photo yet</span>
            </span>
          )
        )}
        {mine && (
          <span className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-[var(--card)]/85 text-xs font-medium">
            <Loader2 size={18} className="animate-spin" />
            {busy?.step === "preparing" ? "Preparing photo…" : "Uploading…"}
          </span>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          disabled={!!busy}
          onClick={() => cameraRef.current?.click()}
          className="flex h-10 items-center justify-center gap-1.5 rounded-[5px] bg-[var(--primary)] text-xs font-semibold text-[var(--primary-foreground)] transition hover:opacity-90 disabled:opacity-50"
        >
          <Camera size={15} /> {path ? "Retake photo" : "Take photo"}
        </button>
        <button
          type="button"
          disabled={!!busy}
          onClick={() => fileRef.current?.click()}
          className="flex h-10 items-center justify-center gap-1.5 rounded-[5px] border border-[var(--border)] bg-[var(--background)] text-xs font-medium transition hover:bg-[var(--muted)] disabled:opacity-50"
        >
          <ImageUp size={15} /> Upload
        </button>
      </div>
      {/* capture opens the back camera on phones; on computers it falls back to a file picker */}
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={pick} />
      <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={pick} />
    </div>
  );
}

function SavedCardCategorySheet({
  card,
  allCategories,
  onClose,
  onSave,
}: {
  card: SavedItem;
  allCategories: string[];
  onClose: () => void;
  onSave: (cat: string) => void;
}) {
  const [selectedCat, setSelectedCat] = useState<string>(card.category || "");
  const [customCat, setCustomCat] = useState<string>("");
  const [isCustom, setIsCustom] = useState(false);

  const predefined = Array.from(new Set([...DEFAULT_CATEGORIES, ...allCategories]));

  function handleSave() {
    const finalCat = isCustom ? customCat.trim() : selectedCat.trim();
    onSave(finalCat);
  }

  return (
    <Sheet
      title="Categorize Card"
      description="Organize your saved cards into custom categories"
      onClose={onClose}
    >
      {/* Prefilled Read-Only Card Details */}
      <div className="flex items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--muted)]/50 p-3">
        <Avatar
          name={card.owner_name || card.business_name}
          src={card.logo_url || card.avatar_url}
          size={42}
          shape="rounded"
        />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-[var(--foreground)]">
            {card.owner_name || card.business_name || "Unknown"}
          </p>
          <p className="truncate text-xs text-[var(--muted-foreground)]">
            {[card.job_title, card.owner_name ? card.business_name : null].filter(Boolean).join(" · ") || "Namma Info card"}
          </p>
          {card.category && (
            <span className="mt-1 inline-flex items-center gap-1 rounded-[4px] border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--foreground)]">
              Current: {card.category}
            </span>
          )}
        </div>
      </div>

      <div className="mt-5 space-y-3">
        <p className="text-[13px] font-medium text-[var(--foreground)]">Select Category</p>
        <div className="flex flex-wrap gap-1.5">
          {predefined.map((c) => (
            <Chip
              key={c}
              active={!isCustom && selectedCat === c}
              onClick={() => {
                setIsCustom(false);
                setSelectedCat(c);
              }}
            >
              <Dot category={c} />
              {c}
            </Chip>
          ))}
          <Chip
            active={isCustom}
            onClick={() => {
              setIsCustom(true);
            }}
          >
            <Plus size={12} /> Custom
          </Chip>
        </div>

        {isCustom && (
          <div className="mt-2">
            <input
              autoFocus
              type="text"
              value={customCat}
              onChange={(e) => setCustomCat(e.target.value)}
              placeholder="e.g. VIP, Client, Vendor"
              maxLength={24}
              className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 text-xs outline-none focus:border-[var(--foreground)]"
            />
          </div>
        )}
      </div>

      <div className="mt-6 flex items-center justify-between gap-2 border-t border-[var(--border)] pt-4">
        {card.category ? (
          <button
            type="button"
            onClick={() => onSave("")}
            className="text-xs font-medium text-rose-600 hover:underline cursor-pointer"
          >
            Remove Category
          </button>
        ) : <div />}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-lg border border-[var(--border)] px-3 text-xs font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="h-9 rounded-lg bg-[var(--foreground)] px-4 text-xs font-semibold text-[var(--background)] hover:opacity-90 cursor-pointer"
          >
            Save Category
          </button>
        </div>
      </div>
    </Sheet>
  );
}

/** Front/back photos of a visitor's business card. Links are private and expire after an hour. */
function CardPhotos({
  front,
  back,
  onEdit,
}: {
  front: string | null;
  back: string | null;
  onEdit?: () => void;
}) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    const paths = [front, back].filter((p): p is string => !!p);
    getCardPhotoUrls(paths).then(setUrls).catch(() => {});
  }, [front, back]);
  const sides = [
    { label: "Front", path: front },
    { label: "Back", path: back },
  ].filter((s) => s.path);

  return (
    <div>
      <div className={`grid gap-2 ${sides.length > 1 ? "grid-cols-2" : "grid-cols-1"}`}>
        {sides.map((s) => {
          const url = urls[s.path!];
          return (
            <a
              key={s.label}
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="group relative block aspect-[1.6] overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--muted)]"
            >
              {url && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={url} alt={`${s.label} of business card`} className="h-full w-full object-cover" loading="lazy" />
              )}
              <span className="absolute bottom-1.5 left-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-medium text-white">{s.label}</span>
            </a>
          );
        })}
      </div>
      <div className="mt-2 flex items-center justify-between gap-2">
        <p className="text-xs text-[var(--muted-foreground)]">Tap a photo to open it full size.</p>
        {onEdit && (
          <button
            type="button"
            onClick={onEdit}
            className="inline-flex items-center gap-1.5 rounded-[5px] border border-[var(--border)] bg-[var(--card)] px-2.5 py-1 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--muted)] transition cursor-pointer"
          >
            <Camera size={13} />
            <span>Edit card</span>
          </button>
        )}
      </div>
    </div>
  );
}

const actionBtn =
  "flex h-[60px] flex-col items-center justify-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] text-xs font-medium text-[var(--foreground)] transition hover:bg-[var(--muted)]";

function Skeletons() {
  return (
    <div className="divide-y divide-[var(--border)] overflow-hidden rounded-xl border border-[var(--border)]">
      {[1, 2, 3, 4, 5].map((i) => (
        <div key={i} className="flex items-center gap-3 px-3.5 py-3">
          <div className="skeleton h-10 w-10 rounded-full" />
          <div className="flex-1 space-y-2">
            <div className="skeleton h-3.5 w-2/5 rounded" />
            <div className="skeleton h-3 w-3/5 rounded" />
          </div>
        </div>
      ))}
    </div>
  );
}

function Empty({ icon, title, text }: { icon: React.ReactNode; title: string; text: string }) {
  return (
    <div className="rounded-xl border border-dashed border-[var(--border)] px-6 py-14 text-center">
      <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full border border-[var(--border)] text-[var(--muted-foreground)]">
        {icon}
      </div>
      <p className="text-sm font-medium">{title}</p>
      <p className="mx-auto mt-1 max-w-[260px] text-[13px] leading-relaxed text-[var(--muted-foreground)]">{text}</p>
    </div>
  );
}

export default function SavedPage() {
  return (
    <Suspense fallback={<div className="mx-auto max-w-lg px-4 py-5"><Skeletons /></div>}>
      <SavedInner />
    </Suspense>
  );
}
