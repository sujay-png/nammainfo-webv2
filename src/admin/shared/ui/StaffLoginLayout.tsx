"use client";

import React from "react";
import { Loader2 } from "lucide-react";
import { AdminThemeToggle } from "@/admin/shared/ui/AdminThemeToggle";

interface StaffLoginLayoutProps {
  /** Small tag + line above the title, e.g. "Staff" / "Admin and designer access". */
  tag: string;
  tagline: string;
  title: string;
  subtitle: string;
  /** Text on the NFC card in the left panel. */
  cardName: string;
  cardRole: string;
  cardCode: string;
  /** Heading and line under the card in the left panel. */
  panelTitle: string;
  panelSubtitle: string;
  emailPlaceholder: string;

  email: string;
  onEmailChange: (value: string) => void;
  password: string;
  onPasswordChange: (value: string) => void;
  showPassword: boolean;
  onToggleShowPassword: () => void;
  loading: boolean;
  error: string | null;
  onSubmit: (e: React.FormEvent) => void;
}

/** Sign-in page shared by the admin console and the partner portal. */
export const StaffLoginLayout: React.FC<StaffLoginLayoutProps> = ({
  tag,
  tagline,
  title,
  subtitle,
  cardName,
  cardRole,
  cardCode,
  panelTitle,
  panelSubtitle,
  emailPlaceholder,
  email,
  onEmailChange,
  password,
  onPasswordChange,
  showPassword,
  onToggleShowPassword,
  loading,
  error,
  onSubmit,
}) => {
  const inputClass =
    "h-[42px] w-full rounded-[5px] border bg-[var(--card)] px-3 text-sm text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] placeholder:opacity-70 outline-none transition-[border-color,box-shadow] focus:border-[var(--foreground)] focus:shadow-[0_0_0_3px_color-mix(in_srgb,var(--foreground)_8%,transparent)]";

  return (
    <div className="grid min-h-screen bg-[var(--background)] text-[var(--foreground)] lg:grid-cols-2">
      {/* Brand panel (desktop only) */}
      <section className="relative hidden flex-col justify-between overflow-hidden border-r border-[var(--border)] bg-[color-mix(in_srgb,var(--foreground)_3%,var(--background))] px-12 py-10 lg:flex select-none">
        <div className="flex items-center gap-2.5">
          <span className="flex h-[26px] w-[26px] items-center justify-center rounded-[5px] bg-[var(--foreground)] font-headline text-sm font-bold text-[var(--background)]">
            N
          </span>
          <span className="font-headline text-base font-semibold tracking-tight">Namma Info</span>
        </div>

        <div className="flex flex-1 items-center justify-center py-10" aria-hidden>
          <div className="relative">
            <div className="absolute inset-0 translate-x-[26px] translate-y-[18px] rotate-[4deg] rounded-[12px] border border-dashed border-[var(--border)]" />
            <div className="relative flex aspect-[1.586] w-[340px] -rotate-6 flex-col justify-between rounded-[12px] bg-[#0A0A0A] px-6 py-[22px] text-[#FAFAFA] shadow-[0_30px_60px_-30px_rgba(0,0,0,0.45)] dark:border dark:border-[#2E2E2E] dark:bg-[#1C1C1C]">
              <div className="flex items-start justify-between">
                <div>
                  <div className="font-headline text-xl font-semibold tracking-tight">{cardName}</div>
                  <div className="mt-1 text-[11px] text-[#A3A3A3]">{cardRole}</div>
                </div>
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                  <path d="M6 8.5a5 5 0 0 1 0 7" />
                  <path d="M9.5 6a9 9 0 0 1 0 12" />
                  <path d="M13 3.5a13 13 0 0 1 0 17" />
                </svg>
              </div>
              <div className="flex items-end justify-between text-[10.5px] tracking-wide text-[#8A8A8A]">
                <span>nammainfo.in</span>
                <span>{cardCode}</span>
              </div>
            </div>
          </div>
        </div>

        <div>
          <h2 className="max-w-[380px] font-headline text-[28px] font-semibold leading-[1.15] tracking-tight">
            {panelTitle}
          </h2>
          <p className="mt-3 max-w-[360px] text-[13px] leading-relaxed text-[var(--muted-foreground)]">
            {panelSubtitle}
          </p>
        </div>
      </section>

      {/* Form */}
      <section className="flex min-h-screen flex-col px-5 py-5 sm:px-12 sm:py-8">
        <div className="flex justify-end">
          <AdminThemeToggle />
        </div>

        <div className="flex flex-1 items-center justify-center py-10">
          <form onSubmit={onSubmit} className="w-full max-w-[360px]">
            <div className="flex items-center gap-2 text-xs text-[var(--muted-foreground)]">
              <span className="rounded-[4px] border border-[var(--border)] px-1.5 py-px text-[11px] text-[var(--foreground)]">
                {tag}
              </span>
              {tagline}
            </div>
            <h1 className="mt-3.5 font-headline text-[32px] font-semibold leading-[1.1] tracking-tight">
              {title}
            </h1>
            <p className="mt-2 text-[13.5px] leading-normal text-[var(--muted-foreground)]">{subtitle}</p>

            {error && (
              <div
                role="alert"
                className="mt-5 rounded-[5px] border border-[var(--border)] border-l-2 border-l-red-700 px-3 py-2.5 text-[12.5px] leading-snug dark:border-l-red-400"
              >
                {error}
              </div>
            )}

            <div className="mt-7 space-y-4">
              <div>
                <label htmlFor="login-email" className="mb-1.5 block text-[12.5px] font-medium">
                  Email
                </label>
                <input
                  id="login-email"
                  type="email"
                  required
                  autoFocus
                  autoComplete="username"
                  placeholder={emailPlaceholder}
                  value={email}
                  onChange={(e) => onEmailChange(e.target.value)}
                  className={`${inputClass} border-[var(--border)]`}
                />
              </div>

              <div>
                <label htmlFor="login-password" className="mb-1.5 block text-[12.5px] font-medium">
                  Password
                </label>
                <div className="relative">
                  <input
                    id="login-password"
                    type={showPassword ? "text" : "password"}
                    required
                    autoComplete="current-password"
                    placeholder="Your password"
                    value={password}
                    onChange={(e) => onPasswordChange(e.target.value)}
                    aria-invalid={Boolean(error) || undefined}
                    className={`${inputClass} pr-[60px] ${
                      error ? "border-red-700 dark:border-red-400" : "border-[var(--border)]"
                    }`}
                  />
                  <button
                    type="button"
                    onClick={onToggleShowPassword}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer rounded-[4px] px-2 py-1.5 text-xs text-[var(--muted-foreground)] outline-none transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)] focus-visible:ring-1 focus-visible:ring-[var(--foreground)]"
                  >
                    {showPassword ? "Hide" : "Show"}
                  </button>
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="mt-6 flex h-[42px] w-full cursor-pointer items-center justify-center gap-2 rounded-[5px] bg-[var(--foreground)] text-[13.5px] font-semibold text-[var(--background)] transition-opacity hover:opacity-90 disabled:cursor-default disabled:opacity-60"
            >
              {loading && <Loader2 size={14} className="animate-spin" />}
              {loading ? "Signing in…" : "Sign in"}
            </button>
          </form>
        </div>

        <div className="flex justify-between text-[11.5px] text-[var(--muted-foreground)]">
          <span>© {new Date().getFullYear()} Namma Info</span>
          <span>Access is logged</span>
        </div>
      </section>
    </div>
  );
};
