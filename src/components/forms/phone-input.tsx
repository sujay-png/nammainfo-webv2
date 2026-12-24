"use client";

/**
 * Mobile number field for any country.
 *
 * - Country picker (flag + code) on the left, preselected from the person's
 *   phone (last used country, time zone, language), India otherwise.
 * - Typing or pasting a full number with + or 00 ("+44 7911 123456") switches
 *   the country by itself and keeps only the local part in the box.
 * - Phone autofill fills the whole international number.
 * - onChange gets the full number ("+44 7911 123456"), or "" when empty;
 *   check it with formatPhone() from "@/lib/phone".
 *
 * The country button opens a searchable list (CountryPicker): flags, names and
 * codes; type a country name ("ger", "dubai", "uk") or a code ("44", "+971").
 * The "+" is fixed; only the code after it changes with the country.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search } from "lucide-react";
import {
  ALL_COUNTRIES,
  callingCode,
  countryName,
  flagOf,
  guessCountry,
  nationalPlaceholder,
  parsePhone,
  rememberCountry,
  splitInternational,
  type CountryCode,
} from "@/lib/phone";

/** Shown first in the list. */
const COMMON: CountryCode[] = ["IN", "AE", "US", "GB", "SA", "QA", "SG", "AU", "CA"];

/** Other names people type for a country. */
const ALIASES: Partial<Record<CountryCode, string>> = {
  AE: "uae dubai abu dhabi emirates", US: "usa america united states", GB: "uk england britain london scotland wales",
  SA: "ksa saudi riyadh jeddah", IN: "bharat", KR: "korea south korea", KP: "north korea", RU: "russia",
  NL: "holland", CZ: "czech", CI: "ivory coast", MM: "burma", TR: "turkey turkiye", CH: "swiss", DE: "germany deutschland",
  LK: "ceylon", NZ: "new zealand", HK: "hong kong", BH: "bahrain", OM: "oman muscat", KW: "kuwait", QA: "qatar doha",
};

type Props = {
  value: string;
  onChange: (full: string) => void;
  /** Classes for the outer box (border, height, radius...). */
  className?: string;
  /** Classes for the number input. */
  inputClassName?: string;
  /** Classes for the country button. */
  countryClassName?: string;
  placeholder?: string;
  required?: boolean;
  autoFocus?: boolean;
  disabled?: boolean;
  id?: string;
  name?: string;
  "aria-invalid"?: boolean;
  onBlur?: () => void;
};

function initial(value: string): { country: CountryCode; national: string } {
  const v = (value ?? "").trim();
  if (!v) return { country: guessCountry(), national: "" };
  const split = splitInternational(v);
  if (split) return split;
  // Stored without a code (older Indian numbers) or typed locally.
  const p = parsePhone(v);
  if (p?.country) return { country: p.country, national: p.formatInternational().slice(p.countryCallingCode.length + 2) };
  return { country: guessCountry(), national: v };
}

function compose(country: CountryCode, national: string): string {
  const n = national.trim();
  if (!n) return "";
  // Still typing a +code we can't place yet ("+1 4"): pass it on as typed.
  if (/^(\+|00)/.test(n)) return n;
  // A local number typed with its trunk prefix ("07911 123456") is fine:
  // libphonenumber turns it into the right international number.
  const p = parsePhone(n, country);
  if (p && p.country === country) return p.formatInternational();
  return `+${callingCode(country)} ${n}`;
}

export function PhoneInput({
  value,
  onChange,
  className = "",
  inputClassName = "",
  countryClassName = "",
  placeholder,
  required,
  autoFocus,
  disabled,
  id,
  name,
  onBlur,
  ...rest
}: Props) {
  const [state, setState] = useState(() => initial(value));
  const emitted = useRef(value);

  // Value changed from outside (prefill, reset): take it over.
  useEffect(() => {
    if (value === emitted.current) return;
    emitted.current = value;
    setState(initial(value));
  }, [value]);

  function update(country: CountryCode, national: string) {
    setState({ country, national });
    const full = compose(country, national);
    emitted.current = full;
    onChange(full);
  }

  return (
    <div className={`flex items-stretch ${className}`}>
      <CountryPicker
        value={state.country}
        disabled={disabled}
        className={countryClassName}
        onPick={(c) => {
          rememberCountry(c);
          update(c, state.national);
        }}
      />
      <input
        id={id}
        name={name}
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        required={required}
        autoFocus={autoFocus}
        disabled={disabled}
        aria-invalid={rest["aria-invalid"]}
        placeholder={placeholder ?? nationalPlaceholder(state.country)}
        value={state.national}
        onChange={(e) => {
          const text = e.target.value;
          const split = /^\s*(\+|00)/.test(text) ? splitInternational(text, state.country) : null;
          if (split) {
            rememberCountry(split.country);
            update(split.country, split.national);
          } else {
            update(state.country, text.replace(/^\s+/, ""));
          }
        }}
        onBlur={() => {
          // Tidy the spacing once they're done ("791112345 6" -> "7911 123456").
          const p = parsePhone(state.national, state.country);
          if (p && p.country === state.country) {
            const tidy = p.formatInternational().slice(p.countryCallingCode.length + 2);
            if (tidy !== state.national) update(state.country, tidy);
          }
          onBlur?.();
        }}
        className={`min-w-0 flex-1 bg-transparent outline-none ${inputClassName}`}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Country picker: flag + fixed "+" + code; opens a searchable list    */
/* ------------------------------------------------------------------ */

type Option = { c: CountryCode; name: string; code: string; flag: string; hay: string };

let allOptions: Option[] | null = null;
function options(): Option[] {
  allOptions ??= ALL_COUNTRIES.map((c) => {
    const name = countryName(c);
    return { c, name, code: callingCode(c), flag: flagOf(c), hay: `${name} ${c} ${ALIASES[c] ?? ""}`.toLowerCase() };
  }).sort((x, y) => x.name.localeCompare(y.name));
  return allOptions;
}

function search(q: string): Option[] {
  const all = options();
  const t = q.trim().toLowerCase().replace(/^\+/, "");
  if (!t) {
    const top = COMMON.map((c) => all.find((o) => o.c === c)!).filter(Boolean);
    return [...top, ...all.filter((o) => !COMMON.includes(o.c))];
  }
  if (/^\d+$/.test(t)) {
    // By code: exact code first ("1" -> US, Canada…), then longer codes.
    // Common countries first among the same code: +44 -> United Kingdom before Jersey.
    const pri = (o: Option) => (COMMON.includes(o.c) ? COMMON.indexOf(o.c) : 99);
    return all
      .filter((o) => o.code.startsWith(t))
      .sort((x, y) => x.code.length - y.code.length || pri(x) - pri(y) || x.name.localeCompare(y.name));
  }
  const words = t.split(/\s+/);
  const tokens = (o: Option) => o.hay.split(/[\s,()'.-]+/);
  // Words that start with what was typed ("ger" -> Germany), else anywhere in the name ("ger" -> Algeria).
  let hits = all.filter((o) => words.every((w) => tokens(o).some((k) => k.startsWith(w))));
  if (!hits.length) hits = all.filter((o) => words.every((w) => o.hay.includes(w)));
  const rank = (o: Option) => (o.name.toLowerCase().startsWith(t) ? 0 : 1);
  return hits.sort((x, y) => rank(x) - rank(y) || x.name.localeCompare(y.name));
}

function CountryPicker({
  value,
  onPick,
  disabled,
  className = "",
}: {
  value: CountryCode;
  onPick: (c: CountryCode) => void;
  disabled?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; width: number; maxH: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const results = useMemo(() => search(q), [q]);

  function place() {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const vw = window.innerWidth, vh = window.innerHeight;
    const width = Math.min(320, vw - 16);
    const left = Math.max(8, Math.min(r.left, vw - width - 8));
    const below = vh - r.bottom - 12, above = r.top - 12;
    if (below >= 260 || below >= above) setPos({ left, top: r.bottom + 6, width, maxH: Math.min(360, below) });
    else setPos({ left, bottom: vh - r.top + 6, width, maxH: Math.min(360, above) });
  }

  useLayoutEffect(() => {
    if (!open) return;
    place();
    const onMove = () => place();
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!pop.current?.contains(t) && !btn.current?.contains(t)) setOpen(false);
    };
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    document.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  // Every time it closes, the next open starts with an empty search.
  useEffect(() => {
    if (!open) setQ("");
  }, [open]);

  // Start on the selected country when opening; first match while searching.
  useEffect(() => {
    if (!open) return;
    setActive(q ? 0 : Math.max(0, results.findIndex((o) => o.c === value)));
  }, [open, q]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  function choose(o: Option | undefined) {
    if (!o) return;
    onPick(o.c);
    setOpen(false);
    setQ("");
    btn.current?.focus();
  }

  return (
    <>
      <button
        ref={btn}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Country code: ${countryName(value)} +${callingCode(value)}. Change country`}
        title={countryName(value)}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className={`flex shrink-0 items-center gap-1.5 pl-3 pr-2 text-[15px] text-[var(--foreground)] outline-none disabled:opacity-50 ${className}`}
      >
        <span aria-hidden className="text-[18px] leading-none">{flagOf(value)}</span>
        <span className="tabular-nums">
          <span aria-hidden>+</span>
          {callingCode(value)}
        </span>
        <ChevronDown size={14} aria-hidden className={`text-[var(--muted-foreground)] transition ${open ? "rotate-180" : ""}`} />
      </button>

      {open &&
        pos &&
        createPortal(
          <div
            ref={pop}
            role="dialog"
            aria-label="Choose country"
            style={{ position: "fixed", left: pos.left, top: pos.top, bottom: pos.bottom, width: pos.width, maxHeight: pos.maxH }}
            className="z-[300] flex flex-col overflow-hidden rounded-[5px] border border-[var(--border)] bg-[var(--card)] text-[var(--foreground)] shadow-xl"
          >
            <div className="flex items-center gap-2 border-b border-[var(--border)] px-3">
              <Search size={15} aria-hidden className="shrink-0 text-[var(--muted-foreground)]" />
              <input
                autoFocus
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setActive((a) => Math.min(a + 1, results.length - 1));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setActive((a) => Math.max(a - 1, 0));
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    choose(results[active]);
                  } else if (e.key === "Escape") {
                    // Close only the list, not the sheet or popup it sits in.
                    e.preventDefault();
                    e.stopPropagation();
                    setOpen(false);
                    btn.current?.focus();
                  }
                }}
                placeholder="Search country or code"
                aria-label="Search country or code"
                aria-controls="phone-country-list"
                aria-activedescendant={results[active] ? `pc-${results[active].c}` : undefined}
                className="h-11 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-[var(--muted-foreground)]"
              />
            </div>
            <ul ref={list} id="phone-country-list" role="listbox" className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1">
              {results.length === 0 && (
                <li className="px-3 py-3 text-sm text-[var(--muted-foreground)]">No country found for &ldquo;{q}&rdquo;</li>
              )}
              {results.map((o, i) => (
                <li key={o.c}>
                  {!q && i === COMMON.length && <div className="mx-3 my-1 h-px bg-[var(--border)]" />}
                  <button
                    type="button"
                    id={`pc-${o.c}`}
                    data-i={i}
                    role="option"
                    aria-selected={o.c === value}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => choose(o)}
                    className={`flex w-full items-center gap-3 px-3 py-2.5 text-left text-[14px] ${i === active ? "bg-[var(--muted)]" : ""}`}
                  >
                    <span aria-hidden className="text-[18px] leading-none">{o.flag}</span>
                    <span className="min-w-0 flex-1 truncate">{o.name}</span>
                    <span className="tabular-nums text-[var(--muted-foreground)]">+{o.code}</span>
                    {o.c === value ? <Check size={14} aria-hidden className="text-[var(--foreground)]" /> : <span className="w-[14px]" />}
                  </button>
                </li>
              ))}
            </ul>
          </div>,
          document.body,
        )}
    </>
  );
}
