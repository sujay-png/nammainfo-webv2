"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/supabase/client";
import { StaffLoginLayout } from "@/admin/shared/ui/StaffLoginLayout";

export function PartnerLoginView() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const supabase = createClient();
      const { data, error: signInError } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (signInError) throw signInError;

      const authUser = data.user;
      if (!authUser) {
        throw new Error("Unable to authenticate session. Please try again.");
      }

      // Verify Partner privileges in profiles
      const { data: profile, error: profErr } = await supabase
        .from("profiles")
        .select("id, is_partner, is_campaign_manager, role, is_admin")
        .eq("id", authUser.id)
        .maybeSingle();

      const isAdmin = Boolean(
        profile?.is_admin ||
        profile?.role === "admin" ||
        authUser.app_metadata?.role === "admin" ||
        authUser.app_metadata?.is_admin === true
      );

      const isPartner = Boolean(
        (profile as any)?.is_partner ||
        profile?.is_campaign_manager ||
        profile?.role === "partner" ||
        profile?.role === "campaign_manager" ||
        authUser.app_metadata?.is_campaign_manager === true ||
        authUser.app_metadata?.is_partner === true
      );

      // Administrators cannot log in to the Partner Portal
      if (isAdmin && !isPartner) {
        await supabase.auth.signOut();
        setError("Access Denied: Administrators cannot log in to the Partner Portal. Please use the Admin Console at admin.nammainfo.in.");
        setLoading(false);
        return;
      }

      if (!isPartner) {
        await supabase.auth.signOut();
        setError("This account does not have Partner privileges. Please contact the administrator.");
        setLoading(false);
        return;
      }

      // Check if accessing via partner subdomain or main domain
      const isSubdomain =
        typeof window !== "undefined" &&
        (window.location.hostname.startsWith("partner.") ||
          window.location.hostname.startsWith("partner.localhost"));

      if (isSubdomain) {
        router.push("/");
      } else {
        router.push("/partner");
      }
    } catch (err: any) {
      console.error("[Partner Login] Error:", err);
      const msg = err?.message || "Failed to sign in.";
      if (/invalid login credentials/i.test(msg)) {
        setError("Invalid email or password. Please try again.");
      } else if (/unexpected token|not valid json|<!doctype|doctype|syntaxerror|failed to fetch|network/i.test(msg)) {
        setError("Unable to reach the sign-in service right now. Please try again in a moment.");
      } else if (msg.includes("<") || msg.includes(">") || msg.includes("{") || msg.length > 120) {
        setError("Something went wrong while signing in. Please try again.");
      } else {
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <StaffLoginLayout
      tag="Partner"
      tagline="Referral partners"
      title="Welcome back, partner"
      subtitle="Sign in to see your referrals, coupon code and payouts."
      cardName="Partner"
      cardRole="Referral programme"
      cardCode="PARTNER"
      panelTitle="Share Namma Info. Earn on every card."
      panelSubtitle="Track who signed up with your code and when your next payout is due."
      emailPlaceholder="you@example.com"
      email={email}
      onEmailChange={setEmail}
      password={password}
      onPasswordChange={setPassword}
      showPassword={showPassword}
      onToggleShowPassword={() => setShowPassword((v) => !v)}
      loading={loading}
      error={error}
      onSubmit={handleSubmit}
    />
  );
}
