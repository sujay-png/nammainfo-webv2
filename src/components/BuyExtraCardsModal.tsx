"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import {
  X,
  CreditCard,
  ShieldCheck,
  ArrowRight,
  ArrowLeft,
  Loader2,
  Minus,
  Plus,
  Users,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import type { Profile } from "@/lib/supabase/types";
import { useTheme } from "@/components/ThemeProvider";
import { getTheme } from "@/lib/themes";
import { calculatePrimaryCardAddonCost } from "@/lib/pricing";
import {
  GST_PERCENT,
  buildQuote,
  formatRupees,
  initialBillingDetails,
  orderLines,
  validateBillingDetails,
  type BillingDetails,
} from "@/lib/billing/gst";
import { BillingFields, PriceBreakdown, scrollIntoViewOnMount } from "@/components/checkout-billing";

const MAX_COPIES = 20;

interface TeamMember {
  id: string;
  name: string;
  designation: string | null;
}

interface BuyExtraCardsModalProps {
  /** "primary": copies of the owner's card. "team": copies of chosen team members' cards. */
  cardType: "primary" | "team";
  isOpen: boolean;
  onClose: () => void;
  profile: Profile;
  onSuccess?: () => void;
}

/** Extra physical copies of cards the business already has. Adds no new profiles or team slots. */
export default function BuyExtraCardsModal({
  cardType,
  isOpen,
  onClose,
  profile,
  onSuccess,
}: BuyExtraCardsModalProps) {
  const isTeam = cardType === "team";
  const { theme: mode, colorTheme } = useTheme();
  const activePrimaryColor = getTheme(colorTheme).colors[mode]["--primary"];

  const [step, setStep] = useState<1 | 2>(1);
  const [primaryQuantity, setPrimaryQuantity] = useState<number>(1);
  const [members, setMembers] = useState<TeamMember[] | null>(null);
  const [memberQuantities, setMemberQuantities] = useState<Record<string, number>>({});
  const [billing, setBilling] = useState<BillingDetails>(() => initialBillingDetails(profile));
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [shippingData, setShippingData] = useState({
    fullName: profile.owner_name || profile.business_name || "",
    phone: profile.phone || "",
    street: profile.address || "",
    city: profile.city || "",
    pincode: profile.pincode || "",
  });

  const [idempotencyKey, setIdempotencyKey] = useState<string>("");

  // Starts fresh each time it opens. Profile refreshes while it is open must not clear the form.
  useEffect(() => {
    if (isOpen) {
      setStep(1);
      setPrimaryQuantity(1);
      setMemberQuantities({});
      setBilling(initialBillingDetails(profile));
      setErrorMsg(null);
      setIdempotencyKey(`${cardType}_extra_${profile.id}_${Date.now()}`);
      setShippingData({
        fullName: profile.owner_name || profile.business_name || "",
        phone: profile.phone || "",
        street: profile.address || "",
        city: profile.city || "",
        pincode: profile.pincode || "",
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, cardType, profile.id]);

  useEffect(() => {
    if (!isOpen || !isTeam) return;
    let cancelled = false;
    setMembers(null);
    (async () => {
      const { data, error } = await createClient()
        .from("employees")
        .select("id, name, designation")
        .eq("owner_id", profile.id)
        .eq("is_active", true)
        .order("name");
      if (cancelled) return;
      if (error) {
        setErrorMsg("Could not load your team. Please close this and try again.");
        return;
      }
      setMembers((data as TeamMember[] | null) ?? []);
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen, isTeam, profile.id]);

  if (!isOpen) return null;

  const teamItems = (members ?? [])
    .filter((m) => memberQuantities[m.id] > 0)
    .map((m) => ({ employeeId: m.id, name: m.name, quantity: memberQuantities[m.id] }));
  const quantity = isTeam ? teamItems.reduce((sum, t) => sum + t.quantity, 0) : primaryQuantity;
  const { unitPrice } = calculatePrimaryCardAddonCost(quantity);
  const orderType = isTeam ? "team_card_addon" : "primary_card_addon";
  const cardLabel = isTeam ? "Additional Team Member NFC Card" : "Additional Primary NFC Card";
  const quote = buildQuote({
    orderType,
    lines: isTeam ? orderLines.teamCards(teamItems, unitPrice) : orderLines.primaryCards(quantity, unitPrice),
    outsideKarnataka: billing.outsideKarnataka,
  });
  const currentPrimaryCards = Number(profile.primary_card_count || 1);

  const handleNextToAddress = () => {
    setErrorMsg(null);
    setStep(2);
  };

  const handleRazorpayPayment = async () => {
    if (!shippingData.fullName.trim() || !shippingData.phone.trim() || !shippingData.street.trim()) {
      setErrorMsg("Please provide your delivery recipient name, phone, and street address.");
      return;
    }
    if (!shippingData.city.trim() || !/^\d{6}$/.test(shippingData.pincode.trim())) {
      setErrorMsg("Please provide your delivery city and 6-digit PIN code.");
      return;
    }
    const billingError = validateBillingDetails(billing);
    if (billingError) {
      setErrorMsg(billingError);
      return;
    }

    setLoading(true);
    setErrorMsg(null);

    try {
      // Step 1: Call create-order backend API
      const res = await fetch("/api/payments/razorpay/create-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderType,
          cardQuantity: quantity,
          teamItems: isTeam
            ? teamItems.map((t) => ({ employeeId: t.employeeId, quantity: t.quantity }))
            : undefined,
          billing,
          shippingAddress: shippingData,
          idempotencyKey,
        }),
      });

      const orderData = await res.json();

      if (!res.ok || orderData.error) {
        throw new Error(orderData.error || "Failed to create payment order");
      }

      const { razorpayOrderId, amount, key } = orderData;

      if (!key) {
        throw new Error("Razorpay API Key is not configured in environment variables.");
      }

      const loadScript = () =>
        new Promise((resolve) => {
          if ((window as any).Razorpay) return resolve(true);
          const script = document.createElement("script");
          script.src = "https://checkout.razorpay.com/v1/checkout.js";
          script.onload = () => resolve(true);
          script.onerror = () => resolve(false);
          document.body.appendChild(script);
        });

      const isLoaded = await loadScript();

      if (!isLoaded || !(window as any).Razorpay) {
        throw new Error("Failed to load Razorpay payment gateway SDK.");
      }

      const options = {
        key,
        amount,
        currency: "INR",
        name: "Namma Info",
        description: `${cardLabel} (${quantity} ${quantity === 1 ? "Card" : "Cards"})`,
        order_id: razorpayOrderId,
        prefill: {
          name: shippingData.fullName,
          contact: shippingData.phone,
          email: profile.email || "",
        },
        theme: {
          color: activePrimaryColor || "#0a0a0a",
        },
        handler: async function (response: any) {
          await verifyPayment({
            razorpayOrderId: response.razorpay_order_id,
            razorpayPaymentId: response.razorpay_payment_id,
            razorpaySignature: response.razorpay_signature,
            shippingAddress: shippingData,
            idempotencyKey,
          });
        },
        modal: {
          ondismiss: function () {
            setLoading(false);
          },
        },
      };

      const rzp = new (window as any).Razorpay(options);
      rzp.open();
    } catch (err: any) {
      console.error("Payment flow error:", err);
      setErrorMsg(err.message || "Payment initialization failed. Please try again.");
      setLoading(false);
    }
  };

  const verifyPayment = async (verifyPayload: any) => {
    try {
      const res = await fetch("/api/payments/razorpay/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(verifyPayload),
      });

      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || "Payment verification failed");
      }

      if (onSuccess) {
        onSuccess();
      } else {
        window.location.reload();
      }
      onClose();
    } catch (err: any) {
      console.error("Verification error:", err);
      setErrorMsg(err.message || "Payment verified locally, but sync failed.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-sm animate-fade-in">
      <div className="w-full max-w-lg max-h-[92dvh] flex flex-col rounded-[5px] border border-[var(--border)] bg-[var(--card)] shadow-2xl relative overflow-hidden">
        {/* Close Button */}
        <button
          onClick={onClose}
          disabled={loading}
          aria-label="Close"
          className="absolute top-4 right-4 p-2 rounded-[5px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--accent)] transition-colors cursor-pointer z-10"
        >
          <X size={18} />
        </button>

        {/* Modal Header */}
        <div className="p-5 sm:p-6 pb-3 border-b border-[var(--border)] space-y-1">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--primary)] border border-[var(--border)] rounded-[4px] px-2 py-0.5 bg-[var(--accent)]">
              {isTeam ? "Team Card Addon" : "Primary Card Addon"}
            </span>
            {!isTeam && (
              <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                Current: {currentPrimaryCards} active
              </span>
            )}
          </div>
          <h2 className="font-headline text-lg sm:text-xl font-bold text-[var(--foreground)]">
            {isTeam ? "Order Additional Team Cards" : "Order Additional Primary NFC Cards"}
          </h2>
          <p className="text-xs text-[var(--muted-foreground)]">
            {isTeam
              ? `Choose how many extra cards each team member needs, at ₹${unitPrice} each plus delivery and GST.`
              : `Get additional engraved NFC cards for your primary business profile at ₹${unitPrice} each plus delivery and GST.`}
          </p>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-4">
          {errorMsg && (
            <div key={errorMsg} ref={scrollIntoViewOnMount} className="rounded-[5px] border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-400">
              {errorMsg}
            </div>
          )}

          {step === 1 && (
            <div className="space-y-4">
              {isTeam ? (
                <TeamMemberPicker
                  members={members}
                  quantities={memberQuantities}
                  onChange={(id, next) => setMemberQuantities((q) => ({ ...q, [id]: next }))}
                />
              ) : (
                <div className="flex items-center justify-between gap-3 rounded-[5px] border border-[var(--border)] bg-[var(--background)] p-4">
                  <div>
                    <span className="font-semibold text-xs text-[var(--foreground)] block">Number of Cards</span>
                    <span className="text-[11px] text-[var(--muted-foreground)]">
                      ₹{unitPrice} per additional physical card
                    </span>
                  </div>
                  <QuantityStepper value={primaryQuantity} min={1} onChange={setPrimaryQuantity} label="cards" />
                </div>
              )}

              {quantity > 0 && (
                <div className="rounded-[5px] border border-[var(--border)] bg-[var(--accent)]/30 p-4 space-y-1 text-xs">
                  <div className="flex items-center justify-between gap-3 text-[var(--muted-foreground)]">
                    <span>
                      {quantity} {quantity === 1 ? "card" : "cards"} × ₹{unitPrice}
                    </span>
                    <span className="font-headline font-bold text-base text-[var(--foreground)]">
                      {formatRupees(quote.subtotal)}
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--muted-foreground)]">
                    Plus {formatRupees(quote.delivery)} delivery and {GST_PERCENT}% GST, shown on the next step.
                  </p>
                </div>
              )}

              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  onClick={handleNextToAddress}
                  disabled={quantity < 1}
                  className="flex items-center gap-2 px-5 py-2.5 rounded-[5px] bg-[var(--primary)] text-[var(--primary-foreground)] font-semibold text-xs shadow-sm hover:opacity-90 active:scale-[0.98] transition-all disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                >
                  <span>Confirm Shipping Address</span>
                  <ArrowRight size={14} />
                </button>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-4">
              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <AddressField
                    label="Recipient Name"
                    value={shippingData.fullName}
                    onChange={(fullName) => setShippingData({ ...shippingData, fullName })}
                    placeholder="Enter recipient name"
                  />
                  <AddressField
                    label="Phone Number"
                    value={shippingData.phone}
                    onChange={(phone) => setShippingData({ ...shippingData, phone })}
                    placeholder="10-digit mobile number"
                  />
                </div>

                <AddressField
                  label="Street Address / Landmark"
                  value={shippingData.street}
                  onChange={(street) => setShippingData({ ...shippingData, street })}
                  placeholder="Building, street name, locality"
                  multiline
                />

                <div className="grid grid-cols-2 gap-3">
                  <AddressField
                    label="City"
                    value={shippingData.city}
                    onChange={(city) => setShippingData({ ...shippingData, city })}
                    placeholder="e.g. Bengaluru"
                  />
                  <AddressField
                    label="PIN Code"
                    value={shippingData.pincode}
                    onChange={(pincode) => setShippingData({ ...shippingData, pincode })}
                    placeholder="6-digit PIN"
                  />
                </div>
              </div>

              <BillingFields value={billing} onChange={setBilling} disabled={loading} />

              {/* Order summary box */}
              <div className="rounded-[5px] border border-[var(--border)] bg-[var(--accent)]/30 p-3.5 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[var(--muted-foreground)]">Item:</span>
                  <span className="font-medium text-[var(--foreground)] text-right">
                    {quantity} × {cardLabel}
                  </span>
                </div>
                {teamItems.map((t) => (
                  <div
                    key={t.employeeId}
                    className="flex items-center justify-between gap-3 pl-3 text-[11px] text-[var(--muted-foreground)]"
                  >
                    <span className="truncate">{t.name}</span>
                    <span className="font-mono shrink-0">× {t.quantity}</span>
                  </div>
                ))}
                <div className="border-t border-[var(--border)] pt-2">
                  <PriceBreakdown quote={quote} totalLabel="Total" />
                </div>
              </div>

              <div className="flex items-center gap-2 text-[11px] text-[var(--muted-foreground)]">
                <ShieldCheck size={15} className="text-emerald-500 shrink-0" />
                <span>100% Secure & Encrypted Payment</span>
              </div>

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  disabled={loading}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-[5px] text-xs font-semibold text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--accent)] transition-colors cursor-pointer"
                >
                  <ArrowLeft size={14} />
                  <span>Back</span>
                </button>
                <button
                  type="button"
                  onClick={handleRazorpayPayment}
                  disabled={loading}
                  className="flex items-center gap-2 px-6 py-2.5 rounded-[5px] bg-[var(--primary)] text-[var(--primary-foreground)] font-semibold text-xs shadow-md hover:opacity-90 active:scale-[0.98] transition-all disabled:opacity-50 cursor-pointer"
                >
                  {loading ? (
                    <>
                      <Loader2 size={15} className="animate-spin" />
                      <span>Processing...</span>
                    </>
                  ) : (
                    <>
                      <CreditCard size={15} />
                      <span>Pay {formatRupees(quote.total)}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function AddressField({
  label,
  value,
  onChange,
  placeholder,
  multiline,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  multiline?: boolean;
}) {
  const className =
    "w-full rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-3.5 py-2 outline-none focus:border-[var(--primary)] transition-all text-xs";
  return (
    <label className="block space-y-1">
      <span className="font-semibold text-[var(--foreground)] text-[11px] font-mono uppercase tracking-wider">
        {label}
      </span>
      {multiline ? (
        <textarea
          rows={2}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={className}
          placeholder={placeholder}
        />
      ) : (
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={className}
          placeholder={placeholder}
        />
      )}
    </label>
  );
}

function QuantityStepper({
  value,
  min,
  onChange,
  label,
}: {
  value: number;
  min: number;
  onChange: (value: number) => void;
  label: string;
}) {
  const button =
    "p-1 rounded-[4px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--accent)] disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed transition";
  return (
    <div className="flex items-center gap-2 border border-[var(--border)] rounded-[5px] bg-[var(--card)] px-2.5 py-1 shrink-0">
      <button
        type="button"
        onClick={() => onChange(Math.max(min, value - 1))}
        disabled={value <= min}
        className={button}
        aria-label={`Decrease ${label}`}
      >
        <Minus size={14} />
      </button>
      <span className="w-8 text-center font-mono font-bold text-xs text-[var(--foreground)]">{value}</span>
      <button
        type="button"
        onClick={() => onChange(Math.min(MAX_COPIES, value + 1))}
        disabled={value >= MAX_COPIES}
        className={button}
        aria-label={`Increase ${label}`}
      >
        <Plus size={14} />
      </button>
    </div>
  );
}

function TeamMemberPicker({
  members,
  quantities,
  onChange,
}: {
  members: TeamMember[] | null;
  quantities: Record<string, number>;
  onChange: (id: string, quantity: number) => void;
}) {
  if (!members) {
    return (
      <div className="space-y-2">
        {[1, 2, 3].map((i) => (
          <div key={i} className="skeleton h-14 rounded-[5px]" />
        ))}
      </div>
    );
  }
  if (members.length === 0) {
    return (
      <div className="rounded-[5px] border border-[var(--border)] bg-[var(--background)] p-6 text-center space-y-2">
        <Users size={20} className="mx-auto text-[var(--muted-foreground)]" />
        <p className="text-xs text-[var(--muted-foreground)]">
          You have no active team members yet. Add a team member first, then order extra cards for them here.
        </p>
        <Link href="/dashboard/team" className="inline-block text-xs font-semibold underline text-[var(--foreground)]">
          Go to Team
        </Link>
      </div>
    );
  }
  return (
    <ul className="divide-y divide-[var(--border)] rounded-[5px] border border-[var(--border)] bg-[var(--background)]">
      {members.map((m) => (
        <li key={m.id} className="flex items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <p className="truncate text-xs font-semibold text-[var(--foreground)]">{m.name}</p>
            {m.designation && (
              <p className="truncate text-[11px] text-[var(--muted-foreground)]">{m.designation}</p>
            )}
          </div>
          <QuantityStepper
            value={quantities[m.id] ?? 0}
            min={0}
            onChange={(next) => onChange(m.id, next)}
            label={`cards for ${m.name}`}
          />
        </li>
      ))}
    </ul>
  );
}
