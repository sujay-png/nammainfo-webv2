"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { StaffLoginLayout } from "@/admin/shared/ui/StaffLoginLayout";

export const AdminLoginView: React.FC = () => {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const supabase = createClient();

      // 1. Authenticate with Supabase Auth
      const { data: authData, error: signInError } =
        await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });

      if (signInError) throw signInError;
      if (!authData.user) throw new Error("No user returned from login.");

      // 2. Verify platform admin or designer privileges in profiles table
      let profile: any = null;
      const { data: profileWithRole, error: profileError } = await supabase
        .from("profiles")
        .select("is_admin, role, business_name")
        .eq("id", authData.user.id)
        .maybeSingle();

      if (profileError) {
        console.warn("Could not check role column, checking is_admin:", profileError.message);
        const { data: fallbackProfile } = await supabase
          .from("profiles")
          .select("is_admin, business_name")
          .eq("id", authData.user.id)
          .maybeSingle();
        profile = fallbackProfile;
      } else {
        profile = profileWithRole;
      }

      const isAdmin = Boolean(profile?.is_admin || profile?.role === "admin");
      const isDesigner = profile?.role === "designer";

      // If neither admin nor designer, deny access and sign out
      if (!profile || (!isAdmin && !isDesigner)) {
        await supabase.auth.signOut();
        throw new Error(
          "Access Denied: This account does not have administrator or designer privileges."
        );
      }

      // 3. Successful login -> route to console
      const isSubdomain =
        typeof window !== "undefined" &&
        (window.location.hostname.startsWith("admin.") ||
          window.location.hostname.startsWith("admin.localhost"));
      router.push(isSubdomain ? "/" : "/admin");
    } catch (err: any) {
      console.error("[Admin Login Error]:", err);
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
      tag="Staff"
      tagline="Admin and designer access"
      title="Sign in to the console"
      subtitle="Use the email and password your admin gave you."
      cardName="Console"
      cardRole="Namma Info · Staff"
      cardCode="ADMIN"
      panelTitle="Every card, order and renewal in one place."
      panelSubtitle="The console your team uses to manage companies, print orders and subscriptions."
      emailPlaceholder="you@nammainfo.in"
      email={email}
      onEmailChange={setEmail}
      password={password}
      onPasswordChange={setPassword}
      showPassword={showPassword}
      onToggleShowPassword={() => setShowPassword((v) => !v)}
      loading={loading}
      error={error}
      onSubmit={handleLogin}
    />
  );
};
