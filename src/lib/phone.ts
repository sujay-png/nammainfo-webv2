/**
 * Phone numbers for every country.
 *
 * Stored form (profiles, team, branches): the international format,
 * e.g. "+91 98765 43210", "+44 7911 123456", "+1 415 555 2671".
 * Indian numbers look exactly as they did before this file went global.
 *
 * Contacts saved by the database before this change can still be a bare
 * 10-digit Indian number ("9876543210"); everything here reads those as +91.
 *
 * Accepts what people actually type or paste: spaces, dashes, brackets,
 * a leading 0 (trunk prefix), a leading "00" instead of "+", and Indian
 * numbers with or without +91.
 */
import {
  AsYouType,
  getCountries,
  getCountryCallingCode,
  parsePhoneNumberFromString,
  type CountryCode,
  type PhoneNumber,
} from "libphonenumber-js";

export type { CountryCode };

/** Used when nothing better is known (no + code, no saved/detected country). */
export const DEFAULT_COUNTRY: CountryCode = "IN";

const COUNTRY_KEY = "ni_phone_country";

function clean(input: string | null | undefined, country: CountryCode = DEFAULT_COUNTRY): string {
  let s = (input ?? "").trim();
  if (s.startsWith("00")) s = "+" + s.slice(2);
  // "919876543210" (Indian number with the code but no +)
  const d = s.replace(/\D/g, "");
  if (country === "IN" && !s.startsWith("+") && d.length === 12 && d.startsWith("91")) s = "+" + d;
  return s;
}

/** Parsed, valid number, or undefined. `country` is used only when the input has no + code. */
export function parsePhone(input: string | null | undefined, country: CountryCode = DEFAULT_COUNTRY): PhoneNumber | undefined {
  const s = clean(input, country);
  if (!s) return undefined;
  const p = parsePhoneNumberFromString(s, country);
  return p && p.isValid() ? p : undefined;
}

/** "+44 7911 123456" (stored/display form), or null if invalid. */
export function formatPhone(input: string | null | undefined, country: CountryCode = DEFAULT_COUNTRY): string | null {
  return parsePhone(input, country)?.formatInternational() ?? null;
}

/** "+447911123456" (for tel:, vCards and APIs), or null if invalid. */
export function toE164(input: string | null | undefined, country: CountryCode = DEFAULT_COUNTRY): string | null {
  return parsePhone(input, country)?.number ?? null;
}

/** Digits for https://wa.me/<digits> (country code included), or null. */
export function whatsappDigits(input: string | null | undefined, country: CountryCode = DEFAULT_COUNTRY): string | null {
  const e = toE164(input, country);
  if (e) return e.slice(1);
  // Not a valid number by the rules: still try something sensible.
  const d = (input ?? "").replace(/\D/g, "");
  if (d.length === 10) return `91${d}`;
  return d.length >= 7 ? d.replace(/^0+/, "") : null;
}

/** For showing any stored number: international format when we can, as stored otherwise. */
export function displayPhone(input: string | null | undefined): string {
  if (!input) return "";
  return formatPhone(input) ?? input;
}

/** tel: href that works from any country. */
export function telHref(input: string | null | undefined): string {
  return `tel:${toE164(input) ?? (input ?? "").replace(/[^0-9+]/g, "")}`;
}

/** The country a stored number belongs to (for prefilling a phone field). */
export function countryOf(input: string | null | undefined): CountryCode | undefined {
  if (!parsePhone(input)) return undefined;
  return splitInternational(input ?? "")?.country ?? parsePhone(input)?.country;
}

export const ALL_COUNTRIES: CountryCode[] = getCountries();

export function callingCode(country: CountryCode): string {
  return getCountryCallingCode(country);
}

/** Flag emoji from a country code ("IN" -> 🇮🇳). */
export function flagOf(country: CountryCode): string {
  return String.fromCodePoint(...[...country].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

let regionNames: Intl.DisplayNames | null = null;
export function countryName(country: CountryCode): string {
  try {
    regionNames ??= new Intl.DisplayNames(["en"], { type: "region" });
    return regionNames.of(country) ?? country;
  } catch {
    return country;
  }
}

/** Example number for a country, as a placeholder ("7400 123456"). */
export function nationalPlaceholder(country: CountryCode): string {
  return PLACEHOLDERS[country] ?? "Mobile number";
}
const PLACEHOLDERS: Partial<Record<CountryCode, string>> = {
  IN: "98765 43210", US: "201 555 0123", CA: "506 234 5678", GB: "7400 123456",
  AE: "50 123 4567", SA: "51 234 5678", QA: "3312 3456", KW: "500 12345", OM: "9212 3456",
  BH: "3600 1234", SG: "8123 4567", MY: "12 345 6789", AU: "412 345 678", NZ: "21 123 4567",
  DE: "1512 3456789", FR: "6 12 34 56 78", IT: "312 345 6789", ES: "612 34 56 78",
  NL: "6 12345678", IE: "85 012 3456", LK: "71 234 5678", NP: "984 1234567",
  BD: "1812 345678", PK: "301 2345678", JP: "90 1234 5678", CN: "131 2345 6789",
  ZA: "71 123 4567", KE: "712 123456", NG: "802 123 4567",
};

/** Time zones of the countries people most often bring a phone from. */
const ZONES: Record<string, CountryCode> = {
  "Asia/Kolkata": "IN", "Asia/Calcutta": "IN", "Asia/Dubai": "AE", "Asia/Riyadh": "SA",
  "Asia/Qatar": "QA", "Asia/Kuwait": "KW", "Asia/Muscat": "OM", "Asia/Bahrain": "BH",
  "Asia/Singapore": "SG", "Asia/Kuala_Lumpur": "MY", "Asia/Colombo": "LK", "Asia/Kathmandu": "NP",
  "Asia/Dhaka": "BD", "Asia/Karachi": "PK", "Asia/Tokyo": "JP", "Asia/Shanghai": "CN",
  "Asia/Hong_Kong": "HK", "Asia/Bangkok": "TH", "Asia/Jakarta": "ID", "Asia/Manila": "PH",
  "Asia/Seoul": "KR", "Europe/London": "GB", "Europe/Dublin": "IE", "Europe/Paris": "FR",
  "Europe/Berlin": "DE", "Europe/Amsterdam": "NL", "Europe/Brussels": "BE", "Europe/Madrid": "ES",
  "Europe/Rome": "IT", "Europe/Zurich": "CH", "Europe/Vienna": "AT", "Europe/Stockholm": "SE",
  "Europe/Oslo": "NO", "Europe/Copenhagen": "DK", "Europe/Helsinki": "FI", "Europe/Warsaw": "PL",
  "Europe/Lisbon": "PT", "Europe/Moscow": "RU", "Europe/Istanbul": "TR", "Australia/Sydney": "AU",
  "Australia/Melbourne": "AU", "Australia/Brisbane": "AU", "Australia/Perth": "AU",
  "Australia/Adelaide": "AU", "Pacific/Auckland": "NZ", "America/Toronto": "CA",
  "America/Vancouver": "CA", "America/New_York": "US", "America/Chicago": "US",
  "America/Denver": "US", "America/Phoenix": "US", "America/Los_Angeles": "US",
  "America/Anchorage": "US", "Pacific/Honolulu": "US", "America/Mexico_City": "MX",
  "America/Sao_Paulo": "BR", "Africa/Johannesburg": "ZA", "Africa/Nairobi": "KE",
  "Africa/Lagos": "NG", "Africa/Cairo": "EG",
};

/**
 * Best guess at the person's country, without asking:
 * 1. the country they last picked in a phone field on this device,
 * 2. their phone's time zone (Asia/Kolkata -> IN, Europe/London -> GB, ...),
 * 3. the region in their browser language ("en-GB" -> GB),
 * 4. India.
 */
export function guessCountry(): CountryCode {
  if (typeof window === "undefined") return DEFAULT_COUNTRY;
  try {
    const saved = localStorage.getItem(COUNTRY_KEY) as CountryCode | null;
    if (saved && ALL_COUNTRIES.includes(saved)) return saved;
  } catch {}
  try {
    const zone = ZONES[Intl.DateTimeFormat().resolvedOptions().timeZone];
    if (zone) return zone;
  } catch {}
  for (const lang of navigator.languages ?? [navigator.language]) {
    const region = lang?.split("-")[1]?.toUpperCase();
    if (region && region.length === 2 && ALL_COUNTRIES.includes(region as CountryCode)) return region as CountryCode;
  }
  return DEFAULT_COUNTRY;
}

export function rememberCountry(country: CountryCode) {
  try {
    localStorage.setItem(COUNTRY_KEY, country);
  } catch {}
}

/**
 * What someone typed or pasted into the number box, split into country + national part.
 * "+44 7911 123456" -> { country: "GB", national: "7911 123456" }.
 * Returns null when the text has no + code (keep the selected country).
 */
export function splitInternational(
  text: string,
  prefer?: CountryCode,
): { country: CountryCode; national: string } | null {
  const s = clean(text, "ZZ" as CountryCode);
  if (!s.startsWith("+")) return null;
  const t = new AsYouType();
  t.input(s);
  const code = t.getCallingCode();
  let country = t.getCountry() ?? parsePhoneNumberFromString(s)?.country;
  if (!code || !country) return null;
  // Codes shared by several countries (+1, +44, +7 ...): keep the country
  // already picked, else show the main one (+44 -> UK, not Guernsey).
  // Dialling is the same either way.
  if (prefer && getCountryCallingCode(prefer) === code) country = prefer;
  else if (MAIN_COUNTRY[code]) country = MAIN_COUNTRY[code];
  const digits = s.replace(/[^\d]/g, "").slice(code.length);
  const p = parsePhoneNumberFromString(s);
  // Nicely spaced national part when the number is complete ("7911 123456").
  const national = p?.isValid() ? p.formatInternational().slice(code.length + 2) : digits;
  return { country, national };
}

/** The usual country for calling codes that several countries share. */
const MAIN_COUNTRY: Record<string, CountryCode> = {
  "1": "US", "7": "RU", "44": "GB", "47": "NO", "61": "AU", "39": "IT",
  "212": "MA", "262": "RE", "290": "SH", "358": "FI", "590": "GP", "599": "CW",
};

export const PHONE_ERROR = "Enter a valid mobile number for the selected country";

/* ---- Old names, kept so nothing breaks; they now accept every country. ---- */
/** @deprecated use formatPhone */
export const formatIndianMobile = (input: string | null | undefined) => formatPhone(input);
