"use client";

import { formatPhone } from "@/lib/phone";
import { PhoneInput } from "@/components/forms/phone-input";
import { lockScroll, unlockScroll } from "@/lib/scroll-lock";
import { useEffect, useRef, useState } from "react";
import { Camera, Check, Lock, ScanLine, X } from "lucide-react";
import { createClient } from "@/supabase/client";
import { getCurrentUser } from "@/supabase/current-user";
import Avatar from "@/components/ui/avatar";
import { ui } from "@/components/ui/sheet";
import { compressCardPhoto } from "@/features/contacts/lib/compress-card-photo";
import {
  requestCardUploadLinks,
  uploadCardPhoto,
  type CardUploadLinks,
} from "@/features/contacts/services/business-card-upload.service";

/**
 * Shown when someone taps / scans a card, before they see it:
 * "Share your name and number". The details land in the card owner's
 * (or employee's) Contacts tab.
 *
 * When it shows (per card = per business, branch or team member):
 * - New visitor to this card: the form (pre-filled if they shared with
 *   another card on this phone before, so it's one tap).
 * - Already shared with this card on this phone: no form. Shared again
 *   quietly (counts the visit) with a small "shared" note.
 * - Skipped this card: not asked again for 7 days.
 * - Signed-in Namma Info users (both people have Namma Info): no popup.
 *   Their profile details are shared (with a short "shared" note the first
 *   time) and the card lands in their Saved cards.
 * - The card's own business (owner / team): nothing is shown or sent, unless
 *   they fill in "Share your details" themselves on a colleague's card.
 *
 * Optional: "Scan your business card" opens the camera for the front, then
 * the back. As soon as the back photo is taken the visitor goes straight to
 * the profile; the photos are compressed (~80-180 KB) and uploaded in the
 * background. With a card photo, typing a name/number becomes optional.
 */
const DETAILS_KEY = "nammainfo:visitorDetails";
/** Cards this phone already shared with / skipped: { "<card key>": timestamp }. */
const SHARED_KEY = "nammainfo:visitorSharedWith";
const SKIPPED_KEY = "nammainfo:visitorSkipped";
const SKIP_DAYS = 7;

function readMap(key: string): Record<string, number> {
  try {
    const m = JSON.parse(localStorage.getItem(key) || "{}");
    return m && typeof m === "object" && !Array.isArray(m) ? (m as Record<string, number>) : {};
  } catch {
    return {};
  }
}
function markCard(key: string, card: string) {
  try {
    const m = readMap(key);
    m[card] = Date.now();
    // Keep the newest 200 cards so the list never grows without limit.
    const trimmed = Object.fromEntries(Object.entries(m).sort((x, y) => y[1] - x[1]).slice(0, 200));
    localStorage.setItem(key, JSON.stringify(trimmed));
  } catch {}
}

interface Details {
  name: string;
  phone?: string;
  email?: string;
}

function readDetails(): Details | null {
  try {
    const d = JSON.parse(localStorage.getItem(DETAILS_KEY) || "null") as Details | null;
    return d?.name && (d.phone || d.email) ? d : null;
  } catch {
    return null;
  }
}

interface Target {
  ownerId: string;
  employeeId: string | null;
  /** Set on a branch page, so the contact is tagged with that branch. */
  branchId: string | null;
}

/** "refused" = the database said no (e.g. it is their own card); "failed" = it couldn't be reached. */
type SubmitResult = "saved" | "refused" | "failed";

/** Saves the details in the card owner's Contacts. */
async function submit(
  t: Target,
  d: Details,
  source: string,
  card?: { front: string | null; back: string | null }
): Promise<SubmitResult> {
  const args = {
    p_owner_id: t.ownerId,
    p_employee_id: t.employeeId,
    p_name: d.name,
    p_phone: d.phone ?? null,
    p_email: d.email ?? null,
    p_source: source,
    p_card_front: card?.front ?? null,
    p_card_back: card?.back ?? null,
  };
  const supabase = createClient();
  if (t.branchId) {
    const { data, error } = await supabase.rpc("submit_branch_contact", { p_branch_id: t.branchId, ...args } as never);
    if (!error) return (data as unknown) === true ? "saved" : "refused";
    // Branches migration not run yet: save it without the branch.
    if (!/submit_branch_contact|function .* does not exist|schema cache/i.test(error.message)) {
      console.warn("[VisitorDetailsGate]", error.message);
      return "failed";
    }
  }
  const { data, error } = await supabase.rpc("submit_contact", args as never);
  if (error) console.warn("[VisitorDetailsGate]", error.message);
  if (error) return "failed";
  return (data as unknown) === true ? "saved" : "refused";
}

export default function VisitorDetailsGate({
  ownerId,
  employeeId = null,
  branchId = null,
  personName,
  businessName,
  avatarUrl,
  forceOpen = false,
  onClose,
}: {
  ownerId: string;
  employeeId?: string | null;
  /** The branch page this card was opened on, if any. */
  branchId?: string | null;
  /** Whose card this is (employee name, or owner/business). */
  personName: string;
  businessName: string;
  avatarUrl?: string | null;
  forceOpen?: boolean;
  onClose?: () => void;
}) {
  const [mode, setMode] = useState<"checking" | "form" | "shared" | "failed" | "none">("checking");
  const [sending, setSending] = useState(false);
  /** Set at once, so a quick double tap can't send twice. */
  const sendingRef = useRef(false);
  /** Signed in: the "Saved to your cards" note is at the top, so ours goes below it. */
  const [noteBelow, setNoteBelow] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [useEmail, setUseEmail] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [prefilled, setPrefilled] = useState(false);

  // Business card photos (optional)
  const [cardStep, setCardStep] = useState<"none" | "back">("none");
  const [frontPreview, setFrontPreview] = useState<string | null>(null);
  const frontInput = useRef<HTMLInputElement>(null);
  const backInput = useRef<HTMLInputElement>(null);
  const linksRef = useRef<Promise<CardUploadLinks> | null>(null);
  const frontJobRef = useRef<Promise<string | null> | null>(null);
  useEffect(() => () => { if (frontPreview) URL.revokeObjectURL(frontPreview); }, [frontPreview]);

  // One entry per card: a team member's card, a branch page or the main page.
  const cardKey = employeeId ?? (branchId ? `branch:${branchId}` : ownerId);
  const first = personName.split(" ")[0] || personName;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const user = await getCurrentUser();
      if (cancelled) return;

      let known: Details | null = null;
      if (user) {
        if (user.id === ownerId) return setMode("none");
        const supabase = createClient();
        const meta = (user.user_metadata ?? {}) as { name?: string; role?: string };
        const [{ data }, { data: staff }, { data: memberData }] = await Promise.all([
          supabase.from("profiles").select("owner_name, business_name, phone, email").eq("id", user.id).maybeSingle(),
          // The business's own team members looking at their cards: nothing to share.
          supabase.from("employees").select("id").eq("owner_id", ownerId).eq("user_id", user.id).limit(1),
          // A team member's own name and number are in their team record, not in profiles.
          meta.role === "employee" ? supabase.rpc("my_employee_record") : Promise.resolve({ data: null }),
        ]);
        if (cancelled) return;
        if (staff && staff.length) return setMode("none");
        const p = (data ?? {}) as { owner_name?: string | null; business_name?: string | null; phone?: string | null; email?: string | null };
        const member = (Array.isArray(memberData) ? memberData[0] : memberData) as
          | { owner_id?: string; name?: string | null; phone?: string | null; email?: string | null }
          | null
          | undefined;
        if (member?.owner_id === ownerId) return setMode("none");
        const d: Details = {
          name: member?.name || p.owner_name || meta.name || p.business_name || (user.email ?? "").split("@")[0],
          phone: member?.phone || p.phone || undefined,
          email: member?.email || p.email || user.email || undefined,
        };
        // Both people have Namma Info: no popup. Their details go to this
        // card's contacts, and the card is saved to their Saved cards
        // (AutoSaveCard on the page).
        if (d.name && (d.phone || d.email)) {
          const source = new URLSearchParams(window.location.search).get("src") || "card";
          // Say so the first time only, not on every visit.
          const sharedKey = `${user.id}:${cardKey}`;
          const firstTime = !readMap(SHARED_KEY)[sharedKey];
          submit({ ownerId, employeeId, branchId }, d, source).then((result) => {
            if (result !== "saved") return;
            markCard(SHARED_KEY, sharedKey);
            if (cancelled || !firstTime) return;
            setNoteBelow(true);
            // Never close the form if they opened it meanwhile.
            setMode((m) => (m === "none" ? "shared" : m));
            setTimeout(() => !cancelled && setMode((m) => (m === "shared" ? "none" : m)), 3500);
          });
        }
        return setMode("none");
      } else {
        known = readDetails();
      }

      // Already shared with this card on this phone: don't ask again, just
      // share again quietly so the visit is counted.
      if (known && readMap(SHARED_KEY)[cardKey]) {
        const source = new URLSearchParams(window.location.search).get("src") || "card";
        setMode("none");
        submit({ ownerId, employeeId, branchId }, known, source).then((result) => {
          if (result !== "saved" || cancelled) return;
          setMode((m) => (m === "none" ? "shared" : m));
          setTimeout(() => !cancelled && setMode((m) => (m === "shared" ? "none" : m)), 2500);
        });
        return;
      }
      // Skipped this card recently: leave them alone.
      const skippedAt = readMap(SKIPPED_KEY)[cardKey];
      if (skippedAt && Date.now() - skippedAt < SKIP_DAYS * 86400000) return setMode("none");
      if (known?.name) {
        setName(known.name);
        if (known.phone) {
          setPhone(known.phone);
          setUseEmail(false);
        } else if (known.email) {
          setEmail(known.email);
          setUseEmail(true);
        }
        setPrefilled(!!(known.phone || known.email));
      }
      setMode("form");
    })();
    return () => {
      cancelled = true;
    };
  }, [ownerId, employeeId, branchId, cardKey]);

  // Open and prefill data when manually triggered via forceOpen
  useEffect(() => {
    if (!forceOpen) return;
    const saved = readDetails();
    if (saved) {
      if (saved.name) setName(saved.name);
      if (saved.phone) {
        setPhone(saved.phone);
        setUseEmail(false);
      } else if (saved.email) {
        setEmail(saved.email);
        setUseEmail(true);
      }
    }
    setError(null);
    setCardStep("none");
    setMode("form");
  }, [forceOpen]);

  // Lock scrolling behind the form & handle Escape key
  useEffect(() => {
    if (mode !== "form") return;
    lockScroll();
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") skip();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      unlockScroll();
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [mode]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (sendingRef.current) return;
    if (cardStep === "back") return finishWithCard(null); // card photo taken: details optional
    const n = name.trim();
    const intl = formatPhone(phone);
    const em = email.trim();
    if (n.length < 2) return setError("Please enter your name.");
    if (!useEmail && !intl) return setError("Please enter a valid mobile number. Pick your country first if it isn't shown.");
    if (useEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) return setError("Please enter a valid email.");
    const d: Details = useEmail ? { name: n, email: em } : { name: n, phone: intl! };
    try {
      localStorage.setItem(DETAILS_KEY, JSON.stringify(d));
    } catch {}
    setError(null);
    sendingRef.current = true;
    setSending(true);
    const result = await submit(
      { ownerId, employeeId, branchId },
      d,
      new URLSearchParams(window.location.search).get("src") || "card"
    ).catch((): SubmitResult => "failed");
    sendingRef.current = false;
    setSending(false);
    if (result === "refused") return setError("This card didn't accept your details. Note that you can't share with your own card.");
    if (result === "failed") return setError("Your details weren't shared. Check your internet and try again.");
    markCard(SHARED_KEY, cardKey);
    setMode("shared");
    setTimeout(() => {
      setMode("none");
      onClose?.();
    }, 2500);
  }

  /** Valid parts of whatever the visitor typed (all optional with a card). */
  function typedDetails(): Details {
    const n = name.trim();
    const intl = formatPhone(phone);
    const em = email.trim();
    return {
      name: n.length >= 2 ? n : "",
      phone: !useEmail && intl ? intl : undefined,
      email: useEmail && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em) ? em : undefined,
    };
  }

  // Front photo taken: start compressing + uploading right away, in the
  // background, so it's usually done by the time the back is taken.
  function onFrontPhoto(file: File) {
    setError(null);
    setFrontPreview(URL.createObjectURL(file));
    setCardStep("back");
    frontJobRef.current = compressCardPhoto(file)
      .then((c) => {
        linksRef.current = requestCardUploadLinks(ownerId, employeeId, c.format);
        return linksRef.current.then((links) => uploadCardPhoto(links.front, c.blob));
      })
      .catch((e) => {
        console.warn("[business card] front", e);
        return null;
      });
  }

  // Back photo taken (or "No back side"): go to the profile immediately;
  // finish uploading and saving quietly in the background.
  function finishWithCard(backFile: File | null) {
    const d = typedDetails();
    if (d.name && (d.phone || d.email)) {
      try {
        localStorage.setItem(DETAILS_KEY, JSON.stringify(d));
      } catch {}
    }
    setMode("none");
    onClose?.();
    const source = new URLSearchParams(window.location.search).get("src") || "card";
    (async () => {
      const frontPath = (await frontJobRef.current) ?? null;
      let backPath: string | null = null;
      if (backFile && frontPath && linksRef.current) {
        try {
          const [c, links] = await Promise.all([compressCardPhoto(backFile), linksRef.current]);
          backPath = await uploadCardPhoto(links.back, c.blob);
        } catch (e) {
          console.warn("[business card] back", e);
        }
      }
      if (!frontPath && !(d.name && (d.phone || d.email))) return false; // nothing to save
      const ok = (await submit({ ownerId, employeeId, branchId }, d, source, { front: frontPath, back: backPath })) === "saved";
      if (ok && d.name && (d.phone || d.email)) markCard(SHARED_KEY, cardKey);
      return ok;
    })()
      .catch(() => false)
      .then((ok) => {
        const note = ok ? "shared" : "failed";
        setMode((m) => (m === "none" ? note : m));
        setTimeout(() => setMode((m) => (m === note ? "none" : m)), ok ? 2500 : 5000);
      });
  }

  function skip() {
    try {
      markCard(SKIPPED_KEY, cardKey);
    } catch {}
    setMode("none");
    onClose?.();
  }

  if (mode === "shared" || mode === "failed") {
    return (
      <div
        role="status"
        className={`pointer-events-none fixed inset-x-0 z-[75] flex justify-center px-4 pt-[env(safe-area-inset-top)] ${noteBelow ? "top-16" : "top-3"}`}
      >
        <div className="flex animate-fade-in items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-[13px] text-[var(--foreground)] shadow-[0_8px_24px_-12px_rgba(0,0,0,0.3)]">
          {mode === "shared" ? (
            <>
              <Check size={14} className="text-emerald-600" />
              Contact details shared with {first}
            </>
          ) : (
            <>
              <X size={14} className="text-red-600" />
              Your details weren&apos;t shared. Please try again.
            </>
          )}
        </div>
      </div>
    );
  }
  if (mode !== "form") return null;

  return (
    <div
      className="fixed inset-0 z-[80] flex items-end justify-center bg-black/40 backdrop-blur-sm sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="visitor-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) skip();
      }}
    >
      <form
        onSubmit={onSubmit}
        noValidate
        className="w-full max-w-[420px] animate-slide-up rounded-t-2xl border border-[var(--border)] bg-[var(--background)] shadow-[0_-8px_40px_-12px_rgba(0,0,0,0.3)] sm:rounded-2xl"
      >
        {/* Whose card this is */}
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-4">
          <div className="flex items-center gap-3 min-w-0">
            <Avatar name={personName} src={avatarUrl} size={40} shape="rounded" />
            <div className="min-w-0">
              <p className="truncate text-[15px] font-semibold text-[var(--foreground)]">{personName}</p>
              <p className="truncate text-[13px] text-[var(--muted-foreground)]">{businessName}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={skip}
            className="shrink-0 rounded-lg p-1 text-[var(--muted-foreground)] transition hover:bg-[var(--muted)] hover:text-[var(--foreground)]"
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        <div className="px-5 pb-5 pt-4">
          <h2 id="visitor-title" className="text-[17px] font-semibold tracking-[-0.01em] text-[var(--foreground)]">
            Share your contact details
          </h2>
          <p className="mt-1 text-[13px] leading-relaxed text-[var(--muted-foreground)]">
            So {first} can save your {useEmail ? "email" : "number"} and get back to you.
          </p>
          {prefilled && (
            <p className="mt-2 rounded-md bg-[var(--muted)] px-2.5 py-1.5 text-xs text-[var(--muted-foreground)]">
              Filled in from last time. Check it and tap <b className="text-[var(--foreground)]">Share my details</b>.
            </p>
          )}

          <div className="mt-4 space-y-3.5">
            <label className="block">
              <span className={ui.label}>Name</span>
              <input
                autoFocus={!prefilled}
                autoComplete="name"
                placeholder="Your full name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={ui.input}
              />
            </label>

            <div>
              <div className="mb-1.5 flex items-baseline justify-between">
                <span className="text-[13px] font-medium text-[var(--foreground)]">{useEmail ? "Email" : "Mobile number"}</span>
                <button
                  type="button"
                  onClick={() => {
                    setUseEmail((u) => !u);
                    setError(null);
                  }}
                  className="text-xs text-[var(--muted-foreground)] underline-offset-2 hover:text-[var(--foreground)] hover:underline"
                >
                  {useEmail ? "Use mobile instead" : "Use email instead"}
                </button>
              </div>
              {useEmail ? (
                <input
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  placeholder="name@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={ui.input}
                />
              ) : (
                <PhoneInput
                  value={phone}
                  onChange={setPhone}
                  className="h-11 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--card)] transition focus-within:border-[var(--muted-foreground)] focus-within:shadow-[0_0_0_3px_var(--muted)]"
                  countryClassName="border-r border-[var(--border)] bg-[var(--muted)] pr-2.5"
                  inputClassName="px-3 text-[15px] text-[var(--foreground)] placeholder:text-[var(--muted-foreground)]"
                />
              )}
            </div>
          </div>

          {/* Optional: business card photos */}
          <div className="mt-4">
            {cardStep === "none" ? (
              <button
                type="button"
                onClick={() => frontInput.current?.click()}
                className="flex w-full items-center gap-3 rounded-lg border border-dashed border-[var(--border)] px-3 py-2.5 text-left transition hover:bg-[var(--muted)]"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[var(--muted)] text-[var(--foreground)]">
                  <ScanLine size={17} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-[var(--foreground)]">Scan your business card</span>
                  <span className="block text-xs text-[var(--muted-foreground)]">Optional. Front and back, takes a few seconds.</span>
                </span>
                <Camera size={16} className="shrink-0 text-[var(--muted-foreground)]" />
              </button>
            ) : (
              <div className="rounded-lg border border-[var(--border)] p-3">
                <div className="flex items-center gap-3">
                  {frontPreview && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={frontPreview} alt="Front of your card" className="h-11 w-[70px] shrink-0 rounded-md border border-[var(--border)] object-cover" />
                  )}
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-sm font-medium text-[var(--foreground)]">
                      <Check size={14} className="text-emerald-600" /> Front added
                    </p>
                    <p className="text-xs text-[var(--muted-foreground)]">Now take a photo of the back.</p>
                  </div>
                </div>
                <div className="mt-3 flex gap-2">
                  <button type="button" onClick={() => backInput.current?.click()} className={`${ui.primary} !h-10 flex-1 !text-sm`}>
                    <Camera size={15} /> Photo of back
                  </button>
                  <button
                    type="button"
                    onClick={() => finishWithCard(null)}
                    className="h-10 shrink-0 rounded-lg border border-[var(--border)] px-3 text-sm font-medium text-[var(--muted-foreground)] transition hover:bg-[var(--muted)] hover:text-[var(--foreground)]"
                  >
                    No back side
                  </button>
                </div>
              </div>
            )}
            {/* capture="environment" opens the back camera directly on phones */}
            <input
              ref={frontInput}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onFrontPhoto(f);
                e.target.value = "";
              }}
            />
            <input
              ref={backInput}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) finishWithCard(f);
                e.target.value = "";
              }}
            />
          </div>

          {error && <p className={ui.error}>{error}</p>}

          <button type="submit" disabled={sending} className={`${ui.primary} mt-5`}>
            {sending ? "Sharing..." : prefilled ? "Share my details" : "Continue"}
          </button>

          <div className="mt-3 flex items-center justify-between gap-3">
            <p className="flex items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
              <Lock size={12} className="shrink-0" />
              Only visible to {businessName}
            </p>
            <button
              type="button"
              onClick={skip}
              className="shrink-0 rounded-md px-2 py-1 text-xs text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]"
            >
              Skip
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
