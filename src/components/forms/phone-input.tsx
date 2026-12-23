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
 * The picker is a native <select>, so phones show their own country list.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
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

  const options = useMemo(() => {
    const byName = [...ALL_COUNTRIES]
      .map((c) => ({ c, label: countryName(c) }))
      .sort((a, b) => a.label.localeCompare(b.label));
    return byName;
  }, []);

  return (
    <div className={`flex items-stretch ${className}`}>
      <div
        className={`relative flex shrink-0 cursor-pointer items-center gap-1 pl-3 pr-2 text-[15px] text-[var(--foreground)] ${countryClassName}`}
        title={countryName(state.country)}
      >
        <span aria-hidden className="text-[17px] leading-none">{flagOf(state.country)}</span>
        <span className="tabular-nums text-[var(--muted-foreground)]">+{callingCode(state.country)}</span>
        <ChevronDown size={14} aria-hidden className="text-[var(--muted-foreground)]" />
        <select
          aria-label="Country code"
          disabled={disabled}
          value={state.country}
          onChange={(e) => {
            const c = e.target.value as CountryCode;
            rememberCountry(c);
            update(c, state.national);
          }}
          className="absolute inset-0 cursor-pointer opacity-0"
        >
          <optgroup label="Common">
            {COMMON.map((c) => (
              <option key={`top-${c}`} value={c}>
                {flagOf(c)} {countryName(c)} (+{callingCode(c)})
              </option>
            ))}
          </optgroup>
          <optgroup label="All countries">
            {options.map(({ c, label }) => (
              <option key={c} value={c}>
                {flagOf(c)} {label} (+{callingCode(c)})
              </option>
            ))}
          </optgroup>
        </select>
      </div>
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
