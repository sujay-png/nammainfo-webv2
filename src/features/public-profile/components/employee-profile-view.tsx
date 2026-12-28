"use client";

import { telHref } from "@/lib/phone";
import VisitorDetailsGate from "@/features/contacts/components/visitor-details-popup";
import TapTracker from "@/features/public-profile/components/tap-counter";
import AutoSaveCard from "@/features/saved-cards/components/auto-save-card";
import { useState, useMemo, useEffect } from "react";
import { saveContactFromUrl } from "@/features/save-contact/lib/save-contact";
import Image from "next/image";
import type { Profile, Card, Review, Employee } from "@/supabase/database-types";
import { initials, directionsUrl } from "@/lib/utils";
import { getTheme } from "@/lib/themes";
import PublicProfileView from "@/features/public-profile/components/public-profile-view";
import {
  UserPlus,
  Phone,
  Mail,
  Share2,
  Globe,
  MapPin,
  Navigation,
} from "lucide-react";
import type { Branch, BranchSummary } from "@/features/branches/types";
import { employeePath } from "@/features/branches/lib/paths";
import { PublicCustomLinks } from "@/features/custom-links/components/public-custom-links";
import { cleanCustomLinks } from "@/features/custom-links/types";

/**
 * Ensure a URL string has a protocol prefix.
 */
function ensureProtocol(url: string): string {
  if (!url) return url;
  if (/^https?:\/\//i.test(url)) return url;
  return `https://${url}`;
}

export default function EmployeeProfileView({
  employee,
  owner,
  card,
  reviews,
  employees,
  branch = null,
  branches = [],
  handle,
  referralRef,
}: {
  employee: Employee;
  /** The business. For a branch member, the branch is already merged in (applyBranch). */
  owner: Profile;
  card: Card | null;
  reviews: Review[];
  employees: Employee[];
  /** The member's branch, if they belong to one. */
  branch?: Branch | null;
  branches?: BranchSummary[];
  /** The business's link name (username, or the card link it was opened with). */
  handle?: string;
  /** Referral attribution token (employee partner or owning business). */
  referralRef?: string;
}) {
  const ownerTheme = getTheme(owner.theme);
  const [themeMode, setThemeMode] = useState<"light" | "dark">("light");

  useEffect(() => {
    const isDark =
      document.documentElement.classList.contains("dark");
    setThemeMode(isDark ? "dark" : "light");
  }, []);

  const themeVars = useMemo(() => {
    const vars = ownerTheme.colors[themeMode];
    return vars as Record<string, string>;
  }, [ownerTheme, themeMode]);

  const linkName = handle ?? owner.username;
  const pagePath = linkName ? employeePath(linkName, employee.slug, branch?.slug) : null;
  const [profileUrl, setProfileUrl] = useState("");
  // "Share your details" at the bottom opens this member's form, so the contact reaches them.
  const [showDetailsForm, setShowDetailsForm] = useState(false);

  useEffect(() => {
    setProfileUrl(pagePath ? `${window.location.origin}${pagePath}` : window.location.href);
  }, [pagePath]);

  function saveContact() {
    saveContactFromUrl(
      `/api/vcard/employee/${employee.id}`,
      `${employee.name.replace(/[^a-z0-9 ]/gi, "").trim() || "contact"}.vcf`
    );
  }

  async function shareProfile() {
    if (navigator.share) {
      try {
        await navigator.share({
          title: `${employee.name} · ${owner.business_name ?? "Namma Info"}`,
          text: `${employee.name} — ${employee.designation} at ${owner.business_name ?? "Namma Info"}`,
          url: profileUrl,
        });
      } catch {
        /* cancelled */
      }
    } else {
      await navigator.clipboard.writeText(profileUrl);
    }
  }

  return (
    <main
      className="mx-auto max-w-lg min-h-dvh bg-[var(--background)]"
      style={themeVars as React.CSSProperties}
    >
      <TapTracker profileId={owner.id} employeeId={employee.id} />
      <VisitorDetailsGate
        ownerId={owner.id}
        employeeId={employee.id}
        forceOpen={showDetailsForm}
        onClose={() => setShowDetailsForm(false)}
        branchId={branch?.id ?? null}
        personName={employee.name}
        businessName={owner.business_name || owner.owner_name || "this business"}
        avatarUrl={employee.avatar_url}
      />
      {/* Signed-in visitors save THIS team member's card (not the owner's main card). */}
      <AutoSaveCard
        card={{
          id: owner.id,
          employee_id: employee.id,
          owner_name: employee.name,
          job_title: employee.designation,
          business_name: owner.business_name || owner.owner_name,
          avatar_url: employee.avatar_url,
          logo_url: employee.avatar_url ? null : owner.logo_url,
          username: owner.username,
          slug: owner.slug ?? null,
          href: pagePath,
        }}
        skipFor={[employee.user_id]}
      />
      {/* ===== Hero — Cover + Avatar (exact same layout as company profile) ===== */}
      <div className="relative">
        <div className="relative h-44 w-full overflow-hidden bg-[var(--foreground)]">
          {employee.cover_url ? (
            <Image
              src={employee.cover_url}
              alt=""
              fill
              sizes="(max-width: 512px) 100vw, 512px"
              className="object-cover"
              priority
            />
          ) : owner.cover_url ? (
            <Image
              src={owner.cover_url}
              alt=""
              fill
              sizes="(max-width: 512px) 100vw, 512px"
              className="object-cover"
              priority
            />
          ) : (
            <div className="h-full w-full bg-[var(--foreground)]" />
          )}
        </div>
        <div className="absolute -bottom-12 left-5">
          <div className="relative h-24 w-24 overflow-hidden rounded-2xl border-4 border-[var(--card)] bg-[var(--accent)] shadow-card">
            {employee.avatar_url ? (
              <Image
                src={employee.avatar_url}
                alt=""
                fill
                sizes="96px"
                className="object-cover"
                priority
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center bg-[var(--foreground)] font-headline text-2xl font-bold text-[var(--background)]">
                {initials(employee.name)}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ===== Name + info ===== */}
      <div className="mt-14 px-5">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="font-headline text-xl font-bold text-[var(--foreground)]">
              {employee.name}
            </h1>
            <p className="text-sm text-[var(--muted-foreground)]">
              {[employee.designation, owner.business_name]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {branch && (
              <p className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-2.5 py-1 text-[11px] font-semibold text-[var(--foreground)]">
                <MapPin size={11} />
                {branch.name}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* ===== Action CTAs ===== */}
      <div className="mt-5 flex gap-2 px-5">
        <button
          onClick={saveContact}
          className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-[var(--foreground)] py-3.5 text-xs font-semibold text-[var(--background)] shadow-card-lg transition hover:opacity-90"
        >
          <UserPlus size={15} />
          Add to Contacts
        </button>
        {owner.website && (
          <a
            href={ensureProtocol(owner.website)}
            target="_blank"
            rel="noopener noreferrer"
            className="flex flex-1 items-center justify-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--card)] py-3.5 text-xs font-semibold text-[var(--foreground)] shadow-card transition hover:shadow-card-hover"
          >
            <Globe size={15} />
            Visit Website
          </a>
        )}
      </div>

      {/* Business's custom links (max 3) */}
      <PublicCustomLinks items={cleanCustomLinks((owner as { custom_links?: unknown }).custom_links)} />

      {/* ===== Quick contact ===== */}
      <div className="mt-4 grid grid-cols-3 gap-2 px-5">
        {employee.phone && (
          <a
            href={telHref(employee.phone)}
            className="flex flex-col items-center gap-1 rounded-2xl border border-[var(--border)] bg-[var(--card)] p-3 transition hover:shadow-card"
          >
            <Phone size={18} className="text-[var(--foreground)]" />
            <span className="text-[10px] font-medium text-[var(--muted-foreground)]">Call</span>
          </a>
        )}
        {employee.email && (
          <a
            href={`mailto:${employee.email}`}
            className="flex flex-col items-center gap-1 rounded-2xl border border-[var(--border)] bg-[var(--card)] p-3 transition hover:shadow-card"
          >
            <Mail size={18} className="text-[var(--foreground)]" />
            <span className="text-[10px] font-medium text-[var(--muted-foreground)]">Email</span>
          </a>
        )}
        <button
          onClick={shareProfile}
          className="flex flex-col items-center gap-1 rounded-2xl border border-[var(--border)] bg-[var(--card)] p-3 transition hover:shadow-card"
        >
          <Share2 size={18} className="text-[var(--foreground)]" />
          <span className="text-[10px] font-medium text-[var(--muted-foreground)]">Share</span>
        </button>
      </div>

      {/* Get Directions: the business's Maps link or address (a branch
          member's card already has the branch's location merged in). */}
      {directionsUrl(owner) && (
        <div className="mt-3 px-5">
          <a
            href={directionsUrl(owner)!}
            target="_blank"
            rel="noopener noreferrer"
            className="flex w-full items-center justify-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--card)] py-3 text-xs font-semibold text-[var(--foreground)] transition hover:shadow-card"
          >
            <Navigation size={15} />
            Get Directions
          </a>
        </div>
      )}

      {/* ===== COMPANY PROFILE label ===== */}
      <div className="mt-6 px-5">
        <p className="text-center font-mono text-[10px] font-semibold uppercase tracking-widest text-[var(--muted-foreground)]">
          Company Profile
        </p>
      </div>

      {/* ===== Company sections (services, gallery, reviews, etc.) — no hero ===== */}
      <PublicProfileView
        profile={owner}
        card={card}
        reviews={reviews}
        employees={employees}
        branch={branch}
        branches={branches}
        handle={linkName ?? undefined}
        referralRef={referralRef}
        isEmployeeView
        onShareDetails={() => setShowDetailsForm(true)}
        hideHero
      />
    </main>
  );
}
