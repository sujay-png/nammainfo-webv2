"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/supabase/client";
import BusinessTypePicker from "@/features/business-type/components/business-type-picker";
import {
  ArrowRight,
  Loader2,
  CheckCircle2,
  User,
  Building2,
  Briefcase,
  Phone,
  Globe,
  MapPin,
} from "lucide-react";
import { showInstallAfterLogin } from "@/features/install-app/components/add-to-home-screen-popup";
import { formatIndianMobile, PHONE_ERROR } from "@/lib/phone";

export default function OnboardingPage() {
  const router = useRouter();
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(false);
  const [usernameAvailable, setUsernameAvailable] = useState<boolean | null>(
    null
  );
  const [checkingUsername, setCheckingUsername] = useState(false);
  const [phoneError, setPhoneError] = useState<string | null>(null);

  const [form, setForm] = useState({
    owner_name: "",
    business_name: "",
    job_title: "",
    phone: "",
    email: "",
    website: "",
    address: "",
    city: "",
    pincode: "",
    username: "",
    bio: "",
    business_type: "",
  });

  // Arrived from a sign-up confirmation email in the "save this card"
  // flow — no onboarding steps; go straight to Saved Cards.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("saved") !== "1") return;
    const supabase = createClient();
    const go = () => {
      showInstallAfterLogin(); // new account from the confirmation email
      router.replace("/dashboard/saved");
    };
    supabase.auth.getSession().then(({ data }) => {
      if (data.session) return go();
      const { data: sub } = supabase.auth.onAuthStateChange((_e, session) => {
        if (session) {
          sub.subscription.unsubscribe();
          go();
        }
      });
    });
  }, [router]);

  useEffect(() => {
    // Pre-fill email from auth
    (async () => {
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (user) {
        // Prevent admin accounts from onboarding as customers
        const { data: prof } = await supabase
          .from("profiles")
          .select("is_admin")
          .eq("id", user.id)
          .maybeSingle();

        if (prof?.is_admin) {
          router.replace("/admin");
          return;
        }

        // Mobile number given at sign-up.
        const signupPhone = (user.user_metadata as { phone?: string } | undefined)?.phone;
        setForm((f) => ({
          ...f,
          email: user.email ?? f.email,
          phone: f.phone || signupPhone || "",
        }));

        // Link referral on mount if ref exists in query, localStorage, or user metadata
        try {
          const queryRef = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("ref") : null;
          const storedRef = typeof window !== "undefined" ? localStorage.getItem("nammainfo:referral") : null;
          const metaRef = (user.user_metadata as { ref?: string } | undefined)?.ref;
          const effectiveRef = queryRef || storedRef || metaRef;

          if (effectiveRef) {
            await fetch("/api/referrals/link", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ ref: effectiveRef }),
            });
          }
        } catch (refErr) {
          console.warn("Referral link on mount warning:", refErr);
        }
      }
    })();
  }, [router]);

  // Check username availability
  useEffect(() => {
    if (!form.username || form.username.length < 3) {
      setUsernameAvailable(null);
      return;
    }

    const timeout = setTimeout(async () => {
      setCheckingUsername(true);
      const supabase = createClient();
      const { data } = await supabase
        .from("profiles")
        .select("id")
        .eq("username", form.username.toLowerCase())
        .maybeSingle();
      setUsernameAvailable(!data);
      setCheckingUsername(false);
    }, 500);

    return () => clearTimeout(timeout);
  }, [form.username]);

  function updateField(field: string, value: string) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  async function handleSubmit() {
    if (!formatIndianMobile(form.phone)) {
      setStep(2);
      setPhoneError(PHONE_ERROR);
      return;
    }
    setLoading(true);

    try {
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user) {
        // User's email is not confirmed yet — try to get session from signUp
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (!session) {
          alert(
            "Please verify your email before continuing. Check your inbox for a confirmation link."
          );
          setLoading(false);
          return;
        }
      }

      const userId = user?.id ?? (await supabase.auth.getSession()).data.session?.user?.id;
      if (!userId) {
        alert("Session expired. Please sign in again.");
        setLoading(false);
        router.push("/signup");
        return;
      }

      const username = form.username.toLowerCase().replace(/[^a-z0-9-]/g, "");

      // Update the profile (created by the signup trigger)
      const profileUpdate: Record<string, unknown> = {
          owner_name: form.owner_name.trim(),
          business_name: form.business_name.trim() || null,
          job_title: form.job_title.trim() || null,
          phone: formatIndianMobile(form.phone),
          email: form.email.trim() || null,
          website: form.website.trim() || null,
          address: form.address.trim() || null,
          city: form.city.trim() || null,
          pincode: form.pincode.trim() || null,
          username: username || null,
          bio: form.bio.trim() || null,
          business_type: form.business_type || null,
        };
      let { error } = await supabase.from("profiles").update(profileUpdate).eq("id", userId);
      // If the business_type column hasn't been added yet, save the rest.
      if (error && /business_type/.test(error.message)) {
        delete profileUpdate.business_type;
        ({ error } = await supabase.from("profiles").update(profileUpdate).eq("id", userId));
      }

      if (error) {
        console.error("Onboarding error:", error);
        alert("Something went wrong. Please try again.");
        setLoading(false);
        return;
      }

      // Update the existing card's slug (card was already created by the signup trigger)
      if (username) {
        await supabase
          .from("cards")
          .update({ public_slug: username })
          .eq("profile_id", userId);
      }

      // Link referral if user came through a card or campaign manager link
      try {
        const queryRef = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("ref") : null;
        const storedRef = typeof window !== "undefined" ? localStorage.getItem("nammainfo:referral") : null;
        const effectiveRef = queryRef || storedRef;

        if (effectiveRef) {
          await fetch("/api/referrals/link", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ref: effectiveRef }),
          });
          if (typeof window !== "undefined") {
            localStorage.removeItem("nammainfo:referral");
          }
        }
      } catch (refErr) {
        console.warn("Referral link warning:", refErr);
      }

      showInstallAfterLogin(); // just finished signing up
      router.push("/dashboard");
    } catch (err) {
      console.error("Onboarding error:", err);
      alert("Something went wrong. Please try again.");
      setLoading(false);
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-white px-4 py-8">
      <div className="w-full max-w-sm">
        {/* Progress */}
        <div className="mb-8">
          <div className="flex gap-2">
            {[1, 2, 3].map((s) => (
              <div
                key={s}
                className={`h-1 flex-1 rounded-full transition-colors ${
                  s <= step ? "bg-ink-950" : "bg-ink-100"
                }`}
              />
            ))}
          </div>
          <p className="mt-3 text-xs text-ink-400">Step {step} of 3</p>
        </div>

        {/* Step 1: Personal */}
        {step === 1 && (
          <div className="animate-fade-in">
            <h2 className="mb-1 text-xl font-semibold text-ink-950">
              Tell us about you
            </h2>
            <p className="mb-6 text-sm text-ink-400">
              This appears on your digital business card
            </p>

            <div className="space-y-3">
              <InputField
                icon={<User size={16} />}
                placeholder="Your full name *"
                value={form.owner_name}
                onChange={(v) => updateField("owner_name", v)}
                required
              />
              <InputField
                icon={<Building2 size={16} />}
                placeholder="Business name"
                value={form.business_name}
                onChange={(v) => updateField("business_name", v)}
              />
              <InputField
                icon={<Briefcase size={16} />}
                placeholder="Job title / designation"
                value={form.job_title}
                onChange={(v) => updateField("job_title", v)}
              />
              <div className="pt-2">
                <BusinessTypePicker
                  value={form.business_type}
                  onChange={(v) => updateField("business_type", v)}
                />
              </div>
            </div>

            <button
              onClick={() => {
                if (!form.owner_name.trim() || !form.business_type) return;
                setStep(2);
              }}
              disabled={!form.owner_name.trim() || !form.business_type}
              className="mt-6 flex w-full items-center justify-center gap-2 rounded-2xl bg-ink-950 py-3.5 text-sm font-semibold text-white transition hover:bg-ink-800 disabled:opacity-40"
            >
              Continue
              <ArrowRight size={15} />
            </button>
          </div>
        )}

        {/* Step 2: Contact */}
        {step === 2 && (
          <div className="animate-fade-in">
            <h2 className="mb-1 text-xl font-semibold text-ink-950">
              Contact details
            </h2>
            <p className="mb-6 text-sm text-ink-400">
              How people can reach you
            </p>

            <div className="space-y-3">
              <div>
                <InputField
                  icon={<Phone size={16} />}
                  placeholder="Mobile number *"
                  value={form.phone}
                  onChange={(v) => {
                    updateField("phone", v);
                    if (phoneError) setPhoneError(null);
                  }}
                  type="tel"
                  required
                />
                {phoneError && <p className="mt-1.5 px-1 text-xs text-red-500">{phoneError}</p>}
              </div>
              <InputField
                icon={<Globe size={16} />}
                placeholder="Website (optional)"
                value={form.website}
                onChange={(v) => updateField("website", v)}
                type="url"
              />
              <InputField
                icon={<MapPin size={16} />}
                placeholder="Street address / Landmark"
                value={form.address}
                onChange={(v) => updateField("address", v)}
              />
              <div className="grid grid-cols-2 gap-2">
                <InputField
                  placeholder="City"
                  value={form.city}
                  onChange={(v) => updateField("city", v)}
                />
                <InputField
                  placeholder="PIN Code"
                  value={form.pincode}
                  onChange={(v) => updateField("pincode", v)}
                />
              </div>
            </div>

            <div className="mt-6 flex gap-2">
              <button
                onClick={() => setStep(1)}
                className="flex-1 rounded-2xl border border-ink-200 py-3.5 text-sm font-medium text-ink-600 transition hover:bg-ink-50"
              >
                Back
              </button>
              <button
                onClick={() => {
                  if (!formatIndianMobile(form.phone)) {
                    setPhoneError(PHONE_ERROR);
                    return;
                  }
                  setStep(3);
                }}
                className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-ink-950 py-3.5 text-sm font-semibold text-white transition hover:bg-ink-800"
              >
                Continue
                <ArrowRight size={15} />
              </button>
            </div>
          </div>
        )}

        {/* Step 3: Username + Bio */}
        {step === 3 && (
          <div className="animate-fade-in">
            <h2 className="mb-1 text-xl font-semibold text-ink-950">
              Claim your URL
            </h2>
            <p className="mb-6 text-sm text-ink-400">
              This is your unique profile link
            </p>

            <div className="space-y-3">
              <div>
                <label htmlFor="onboarding-username" className="mb-1.5 block px-1 text-xs font-medium text-ink-600">
                  Your link
                </label>
                {/* Fixed part and the part they type are two separate boxes. */}
                <div className="flex items-stretch gap-2">
                  <input
                    value="nammainfo.in/"
                    readOnly
                    tabIndex={-1}
                    aria-label="Fixed part of your link"
                    className="w-[8.5rem] shrink-0 cursor-default select-none rounded-2xl border border-ink-200 bg-ink-50 px-3 py-3.5 text-sm font-medium text-ink-500 outline-none"
                  />
                  <input
                    id="onboarding-username"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    value={form.username}
                    onChange={(e) =>
                      updateField(
                        "username",
                        e.target.value
                          .toLowerCase()
                          .replace(/[^a-z0-9-]/g, "")
                      )
                    }
                    placeholder="yourname"
                    className="min-w-0 flex-1 rounded-2xl border border-ink-200 bg-white px-4 py-3.5 text-sm outline-none transition placeholder:text-ink-300 focus:border-ink-400 focus:ring-1 focus:ring-ink-400"
                  />
                </div>
                {form.username && form.username.length >= 3 && (
                  <div className="mt-1.5 flex items-center gap-1 px-1">
                    {checkingUsername ? (
                      <Loader2 size={12} className="animate-spin text-ink-400" />
                    ) : usernameAvailable ? (
                      <>
                        <CheckCircle2
                          size={12}
                          className="text-emerald-500"
                        />
                        <span className="text-xs text-emerald-600">
                          Available
                        </span>
                      </>
                    ) : usernameAvailable === false ? (
                      <span className="text-xs text-red-500">
                        Already taken — try another
                      </span>
                    ) : null}
                  </div>
                )}
              </div>

              <div>
                <textarea
                  value={form.bio}
                  onChange={(e) => updateField("bio", e.target.value)}
                  placeholder="Short bio about you or your business (optional)"
                  rows={3}
                  className="w-full resize-none rounded-2xl border border-ink-200 bg-white px-4 py-3.5 text-sm outline-none transition placeholder:text-ink-300 focus:border-ink-400 focus:ring-1 focus:ring-ink-400"
                />
              </div>
            </div>

            <div className="mt-6 flex gap-2">
              <button
                onClick={() => setStep(2)}
                className="flex-1 rounded-2xl border border-ink-200 py-3.5 text-sm font-medium text-ink-600 transition hover:bg-ink-50"
              >
                Back
              </button>
              <button
                onClick={handleSubmit}
                disabled={
                  loading ||
                  !form.owner_name.trim() ||
                  (form.username.length > 0 &&
                    (form.username.length < 3 || usernameAvailable === false))
                }
                className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-ink-950 py-3.5 text-sm font-semibold text-white transition hover:bg-ink-800 disabled:opacity-40"
              >
                {loading ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : (
                  <>
                    Launch Profile
                    <ArrowRight size={15} />
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}

function InputField({
  icon,
  placeholder,
  value,
  onChange,
  type = "text",
  required,
}: {
  icon?: React.ReactNode;
  placeholder: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  required?: boolean;
}) {
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-ink-200 bg-white px-4 transition focus-within:border-ink-400 focus-within:ring-1 focus-within:ring-ink-400">
      {icon && <span className="text-ink-400">{icon}</span>}
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        required={required}
        className="w-full bg-transparent py-3.5 text-sm outline-none placeholder:text-ink-300"
      />
    </div>
  );
}
