"use client";

import { useScrollLock } from "@/lib/scroll-lock";
import { parseDiscountFromCouponCode } from "@/lib/coupons/tiers";
import React, { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import {
  X,
  CreditCard,
  Upload,
  CheckCircle2,
  Phone,
  MapPin,
  ShieldCheck,
  ArrowRight,
  ArrowLeft,
  Loader2,
  FileText,
  AlertCircle,
  Check,
  Palette,
  Truck,
  Image as ImageIcon,
  Building2,
  User,
  MessageSquare,
  Minus,
  Plus,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import type { Profile } from "@/lib/supabase/types";
import { useTheme } from "@/components/ThemeProvider";
import { getTheme } from "@/lib/themes";
import {
  buildQuote,
  formatRupees,
  initialBillingDetails,
  orderLines,
  validateBillingDetails,
  type BillingDetails,
} from "@/lib/billing/gst";
import { BillingFields, PriceBreakdown, scrollIntoViewOnMount } from "@/components/checkout-billing";

import { useRouter } from "next/navigation";
import { calculateProfileCompletion } from "@/lib/profile-completion";

interface UpgradeToProModalProps {
  isOpen: boolean;
  onClose: () => void;
  profile: Profile;
  onSuccess?: () => void;
}

type DesignOption = "upload_card" | "custom_details";

export default function UpgradeToProModal({
  isOpen,
  onClose,
  profile,
  onSuccess,
}: UpgradeToProModalProps) {
  const router = useRouter();
  const { theme: mode, colorTheme } = useTheme();
  const activePrimaryColor = getTheme(colorTheme).colors[mode]["--primary"];

  const completion = calculateProfileCompletion(profile);

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Step 1: Design State (Explicit choice required before continuing)
  const [designOption, setDesignOption] = useState<DesignOption | null>(null);

  // Option 1: Existing visiting card file
  const [visitingCardFile, setVisitingCardFile] = useState<File | null>(null);
  const [visitingCardPreview, setVisitingCardPreview] = useState<string | null>(null);

  // Option 2: Custom details
  const [cardDetails, setCardDetails] = useState({
    companyName: profile.business_name || "",
    ownerName: profile.owner_name || "",
    contactNumber: profile.phone || "",
    companyAddress: profile.address || "",
    designNotes: "",
  });
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [logoPreview, setLogoPreview] = useState<string | null>(profile.logo_url || null);
  const [uploadingDesign, setUploadingDesign] = useState<boolean>(false);

  // Step 2: Shipping Address State (default: same as profile)
  const [sameAsProfile, setSameAsProfile] = useState<boolean>(true);
  const [shippingData, setShippingData] = useState({
    fullName: profile.owner_name || profile.business_name || "",
    phone: profile.phone || "",
    street: profile.address || "",
    city: "",
    state: "Karnataka",
    pincode: "",
    notes: "",
  });

  const [billing, setBilling] = useState<BillingDetails>(() => initialBillingDetails(profile));

  // Step 3 / Pricing: Primary card quantity (1 included with base Pro, +₹500 per additional card)
  const [primaryCardQuantity, setPrimaryCardQuantity] = useState<number>(1);

  // Referral Coupon Code State (only pre-applied if referee explicitly used a coupon code)
  const initialCoupon = profile.referred_by_code || null;
  const isPreApplied = Boolean(profile.referred_by_code);
  const [appliedCoupon, setAppliedCoupon] = useState<string | null>(initialCoupon);
  const [appliedDiscountAmount, setAppliedDiscountAmount] = useState<number>(
    parseDiscountFromCouponCode(initialCoupon) ?? 0
  );
  const [couponInput, setCouponInput] = useState<string>("");
  const [isCouponExpanded, setIsCouponExpanded] = useState<boolean>(false);
  const [validatingCoupon, setValidatingCoupon] = useState<boolean>(false);
  const [couponError, setCouponError] = useState<string | null>(null);

  // Unique idempotency key per checkout attempt
  const [idempotencyKey, setIdempotencyKey] = useState<string>("");
  const [mounted, setMounted] = useState(false);
  const prevOpenRef = useRef(false);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useScrollLock(isOpen);

  useEffect(() => {
    // Only reset modal state when transitioning from closed to open
    if (isOpen && !prevOpenRef.current) {
      setStep(1);
      setErrorMsg(null);
      setDesignOption(null);
      setVisitingCardFile(null);
      setVisitingCardPreview(null);
      setPrimaryCardQuantity(1);
      setCardDetails({
        companyName: profile.business_name || "",
        ownerName: profile.owner_name || "",
        contactNumber: profile.phone || "",
        companyAddress: profile.address || "",
        designNotes: "",
      });
      setLogoFile(null);
      setLogoPreview(profile.logo_url || null);
      setIdempotencyKey(`pro_${profile.id}_${Date.now()}`);
      setShippingData({
        fullName: profile.owner_name || profile.business_name || "",
        phone: profile.phone || "",
        street: profile.address || "",
        city: profile.city || "",
        state: "Karnataka",
        pincode: profile.pincode || "",
        notes: "",
      });
      setSameAsProfile(true);
      setBilling(initialBillingDetails(profile));

      // Initialize coupon from profile if explicitly present
      setAppliedCoupon(profile.referred_by_code || null);
      setAppliedDiscountAmount(parseDiscountFromCouponCode(profile.referred_by_code) ?? 0);
      setCouponInput("");
      setCouponError(null);
      setIsCouponExpanded(false);
    }
    prevOpenRef.current = isOpen;
  }, [isOpen, profile.referred_by_code]);

  if (!isOpen || !mounted) return null;

  const extraPrimaryCards = Math.max(0, primaryCardQuantity - 1);
  const extraCost = extraPrimaryCards * 500;
  const basePrice = 1999;
  const couponDiscount =
    appliedCoupon || isPreApplied
      ? appliedDiscountAmount || parseDiscountFromCouponCode(appliedCoupon || profile.referred_by_code) || 500
      : 0;
  const quote = buildQuote({
    orderType: "pro_initial",
    lines: orderLines.proInitial(basePrice, extraPrimaryCards, 500),
    discount: couponDiscount,
    outsideKarnataka: billing.outsideKarnataka,
  });
  const totalAmount = quote.total;

  const handleApplyCoupon = async () => {
    if (!couponInput.trim()) return;
    setValidatingCoupon(true);
    setCouponError(null);

    try {
      const res = await fetch("/api/coupons/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: couponInput.trim() }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || "Invalid coupon code");
      }
      setAppliedCoupon(data.code);
      setAppliedDiscountAmount(Number(data.discountAmount) || parseDiscountFromCouponCode(data.code) || 500);
      setIsCouponExpanded(false);
    } catch (err: any) {
      setCouponError(err.message || "Failed to validate coupon");
    } finally {
      setValidatingCoupon(false);
    }
  };

  // Handle existing visiting card file selection
  const handleVisitingCardChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const file = e.target.files[0];
      setVisitingCardFile(file);
      setDesignOption("upload_card");
      setErrorMsg(null);
      if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) {
        setVisitingCardPreview(null);
      } else {
        setVisitingCardPreview(URL.createObjectURL(file));
      }
    }
  };

  // Handle logo file selection for custom details
  const handleLogoFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const file = e.target.files[0];
      setLogoFile(file);
      setErrorMsg(null);
      setLogoPreview(URL.createObjectURL(file));
    }
  };

  // Upload card design / logo to Supabase Storage
  const uploadFileToStorage = async (file: File, folder: string): Promise<string | null> => {
    try {
      const supabase = createClient();
      const ext = file.name.split(".").pop();
      const rand = Math.random().toString(36).slice(2, 8);
      const path = `${profile.id}/card-designs/${folder}_${Date.now()}_${rand}.${ext}`;

      const { error: uploadError } = await supabase.storage
        .from("profile-media")
        .upload(path, file, { upsert: true });

      if (uploadError) {
        console.warn("Storage upload error:", uploadError);
        const fallbackPath = `card-designs/${profile.id}/${folder}_${Date.now()}_${rand}.${ext}`;
        const { error: fbErr } = await supabase.storage
          .from("profile-media")
          .upload(fallbackPath, file, { upsert: true });
        if (fbErr) {
          console.warn("Fallback upload error:", fbErr);
          return null;
        }
        return supabase.storage.from("profile-media").getPublicUrl(fallbackPath).data.publicUrl;
      }

      const { data } = supabase.storage.from("profile-media").getPublicUrl(path);
      return data?.publicUrl || null;
    } catch (err) {
      console.error("Storage upload failed:", err);
      return null;
    }
  };

  // Step 1 -> Step 2 validation: Must make an explicit choice
  const goToStep2 = () => {
    if (!designOption) {
      setErrorMsg("Please choose how you want your card designed: upload your existing visiting card or enter your business details.");
      return;
    }
    if (designOption === "upload_card" && !visitingCardFile) {
      setErrorMsg("Please upload your existing visiting card or artwork file (PNG, JPG, or PDF) to continue.");
      return;
    }
    if (designOption === "custom_details") {
      if (!cardDetails.companyName.trim()) {
        setErrorMsg("Please enter your Company / Business Name for the card.");
        return;
      }
      if (!cardDetails.ownerName.trim()) {
        setErrorMsg("Please enter Owner / Professional Name for the card.");
        return;
      }
      if (!cardDetails.contactNumber.trim()) {
        setErrorMsg("Please enter Contact Number for the card.");
        return;
      }
      if (!cardDetails.companyAddress.trim()) {
        setErrorMsg("Please enter Company Address for the card.");
        return;
      }

      // Automatically sync details to shipping address so there is zero conflict between steps
      setShippingData((prev) => ({
        ...prev,
        fullName: cardDetails.ownerName.trim() || prev.fullName,
        phone: cardDetails.contactNumber.trim() || prev.phone,
        street: cardDetails.companyAddress.trim() || prev.street,
      }));
    }
    setErrorMsg(null);
    setStep(2);
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  };

  const goToStep3 = () => {
    if (!shippingData.fullName.trim() || !shippingData.phone.trim() || !shippingData.street.trim()) {
      setErrorMsg("Please provide your delivery recipient name, phone, and street address.");
      return;
    }
    if (!shippingData.city.trim() || !shippingData.pincode.trim()) {
      setErrorMsg("Please provide your delivery city and 6-digit PIN code for courier shipping.");
      return;
    }
    const billingError = validateBillingDetails(billing);
    if (billingError) {
      setErrorMsg(billingError);
      return;
    }
    setErrorMsg(null);
    setStep(3);
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  };

  // Initialize Razorpay Payment
  const handleRazorpayPayment = async () => {
    setLoading(true);
    setErrorMsg(null);

    try {
      setUploadingDesign(true);
      let finalDesignUrl: string | null = null;
      let cardDetailsPayload: any = null;

      if (designOption === "upload_card") {
        if (visitingCardFile) {
          finalDesignUrl = await uploadFileToStorage(visitingCardFile, "visiting_card");
        }
        cardDetailsPayload = {
          mode: "uploaded_card",
          fileName: visitingCardFile?.name || "Visiting Card",
          fileUrl: finalDesignUrl,
        };
      } else {
        let logoUrl = profile.logo_url || null;
        if (logoFile) {
          logoUrl = await uploadFileToStorage(logoFile, "logo");
        }
        finalDesignUrl = logoUrl;
        cardDetailsPayload = {
          mode: "custom_details",
          companyName: cardDetails.companyName.trim(),
          ownerName: cardDetails.ownerName.trim(),
          contactNumber: cardDetails.contactNumber.trim(),
          companyAddress: cardDetails.companyAddress.trim(),
          logoUrl,
          designNotes: cardDetails.designNotes.trim(),
        };
      }

      const shippingPayload = {
        ...shippingData,
        cardDetails: cardDetailsPayload,
      };

      // Step 1: Call create-order backend API
      const res = await fetch("/api/payments/razorpay/create-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderType: "pro_initial",
          cardQuantity: primaryCardQuantity,
          billing,
          designUrl: finalDesignUrl,
          designMode: designOption === "upload_card" ? "uploaded" : "team_assist",
          shippingAddress: shippingPayload,
          idempotencyKey,
          couponCode: appliedCoupon || (isPreApplied ? profile.referred_by_code : null),
        }),
      });

      const orderData = await res.json();

      if (!res.ok || orderData.error) {
        throw new Error(orderData.error || "Failed to create payment order");
      }

      const { razorpayOrderId, amount, key, cardQuantity, unitPrice, totalAmount: orderTotal } = orderData;

      if (!key) {
        throw new Error("Razorpay API Key is not configured. Please add NEXT_PUBLIC_RAZORPAY_KEY_ID in .env.");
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
        throw new Error("Failed to load Razorpay payment gateway SDK. Please check your internet connection.");
      }

      // Open official Razorpay modal (supports Test Mode with rzp_test_ keys or Live Mode with rzp_live_ keys)
      const options = {
        key,
        amount,
        currency: "INR",
        name: "Namma Info",
        description:
          primaryCardQuantity > 1
            ? `Pro Subscription + ${primaryCardQuantity} Primary NFC Cards`
            : "Pro Subscription + Custom NFC Business Card",
        order_id: razorpayOrderId,
        prefill: {
          name: shippingData.fullName,
          contact: shippingData.phone.replace(/[^0-9+]/g, ""),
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
            orderType: "pro_initial",
            cardQuantity: cardQuantity || primaryCardQuantity,
            unitPrice: unitPrice || Math.round(totalAmount / primaryCardQuantity),
            totalAmount: orderTotal || totalAmount,
            designUrl: finalDesignUrl,
            designMode: designOption === "upload_card" ? "uploaded" : "team_assist",
            shippingAddress: shippingPayload,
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
    } finally {
      setUploadingDesign(false);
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
    } catch (err: any) {
      setErrorMsg(err.message || "Could not verify payment");
    } finally {
      setLoading(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[9999] flex flex-col sm:items-center sm:justify-center bg-black/80 backdrop-blur-sm p-0 sm:p-4 animate-fade-in">
      <div className="w-full sm:max-w-xl h-dvh sm:h-auto sm:max-h-[90dvh] flex flex-col bg-[var(--card)] rounded-none sm:rounded-[5px] border-0 sm:border border-[var(--border)] shadow-2xl overflow-hidden">
        {/* Fixed Modal Header */}
        <div className="p-4 pt-safe sm:p-5 border-b border-[var(--border)] bg-[var(--card)] shrink-0 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                <CreditCard size={13} className="text-[var(--foreground)]" />
                <span>Pro Membership & NFC Card</span>
              </div>
              <h2 className="font-headline text-lg sm:text-xl font-bold text-[var(--foreground)] leading-tight">
                Claim Your Custom NFC Smart Card
              </h2>
              <p className="text-xs text-[var(--muted-foreground)]">
                Step {step} of 3 • {step === 1 ? "Design Your Card" : step === 2 ? "Shipping Address" : "Review & Pay"}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              className="p-2 -mr-1 rounded-[5px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--accent)] transition-colors cursor-pointer shrink-0"
              aria-label="Close modal"
            >
              <X size={19} />
            </button>
          </div>

          {/* Step Indicator */}
          <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
            {[
              { num: 1, label: "Design", icon: Palette },
              { num: 2, label: "Shipping", icon: Truck },
              { num: 3, label: "Review & Pay", icon: CreditCard },
            ].map((s) => {
              const isActive = step === s.num;
              const isCompleted = step > s.num;
              const Icon = s.icon;
              return (
                <div
                  key={s.num}
                  className={`flex items-center justify-center gap-1 sm:gap-1.5 py-1.5 px-2 rounded-[5px] border text-[11px] font-medium transition-all ${
                    isActive
                      ? "bg-[var(--primary)] text-[var(--primary-foreground)] border-transparent shadow-xs font-semibold"
                      : isCompleted
                      ? "bg-[var(--accent)] text-[var(--foreground)] border-[var(--border)]"
                      : "bg-[var(--accent)]/30 text-[var(--muted-foreground)] border-transparent"
                  }`}
                >
                  {isCompleted ? (
                    <Check size={11} strokeWidth={2.5} className="shrink-0" />
                  ) : (
                    <Icon size={11} className="shrink-0" />
                  )}
                  <span className="truncate">{s.label}</span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Scrollable Form Body */}
        <div ref={scrollContainerRef} className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-4">
          {errorMsg && (
            <div key={errorMsg} ref={scrollIntoViewOnMount} className="flex items-center gap-2 p-3 rounded-[5px] bg-rose-500/10 border border-rose-500/20 text-rose-600 text-xs">
              <AlertCircle size={15} className="shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

        {/* STEP 1: Card Design */}
        {step === 1 && (
          <div className="space-y-4">
            <div className="space-y-3">
              <span className="block text-xs font-semibold text-[var(--foreground)]">
                Choose how you want your card designed:
              </span>

              {/* Option 1: Upload Existing Visiting Card or Artwork */}
              <div
                onClick={() => {
                  setDesignOption("upload_card");
                  setErrorMsg(null);
                }}
                className={`p-4 rounded-[5px] border transition-all cursor-pointer ${
                  designOption === "upload_card"
                    ? "border-[var(--primary)] bg-[var(--accent)]/50 ring-1 ring-[var(--primary)]/30 shadow-xs"
                    : "border-[var(--border)] bg-[var(--card)] hover:border-[var(--primary)]/60 hover:bg-[var(--accent)]/30"
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="h-10 w-10 rounded-[5px] bg-[var(--accent)] border border-[var(--border)] flex items-center justify-center text-[var(--foreground)] shrink-0 mt-0.5">
                      <Upload size={18} />
                    </div>
                    <div className="space-y-1">
                      <p className="text-xs font-semibold text-[var(--foreground)]">
                        Upload Existing Visiting Card / Artwork
                      </p>
                      <p className="text-[11px] text-[var(--muted-foreground)]">
                        Upload a photo of your existing visiting card (front/back) or your ready print file (PNG, JPG, PDF up to 10MB)
                      </p>
                    </div>
                  </div>

                  {/* Radio selector circle */}
                  <div
                    className={`h-5 w-5 rounded-full border-2 flex items-center justify-center shrink-0 transition-all mt-0.5 ${
                      designOption === "upload_card"
                        ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "border-[var(--border)]"
                    }`}
                  >
                    {designOption === "upload_card" && <Check size={11} strokeWidth={3} />}
                  </div>
                </div>

                {/* Uploaded Visiting Card Details / Dropzone Trigger */}
                {designOption === "upload_card" && (
                  <div
                    className="mt-3 pt-3 border-t border-[var(--border)]"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {visitingCardFile ? (
                      <div className="flex items-center justify-between gap-3 p-2 rounded-[5px] border border-[var(--border)] bg-[var(--background)]">
                        <div className="flex items-center gap-3 min-w-0">
                          {visitingCardPreview ? (
                            <img
                              src={visitingCardPreview}
                              alt="Visiting Card Preview"
                              className="h-12 w-16 object-cover rounded-[4px] border border-[var(--border)] shadow-xs shrink-0"
                            />
                          ) : (
                            <div className="h-12 w-16 rounded-[4px] border border-[var(--border)] bg-[var(--muted)] flex flex-col items-center justify-center shrink-0">
                              <FileText size={20} className="text-red-500" />
                              <span className="text-[9px] font-mono uppercase font-bold text-[var(--foreground)]">PDF</span>
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-[var(--foreground)] truncate max-w-[160px] sm:max-w-[240px]">
                              {visitingCardFile.name}
                            </p>
                            <p className="font-mono text-[10px] text-emerald-600 font-medium">
                              Ready for production ({(visitingCardFile.size / 1024).toFixed(0)} KB)
                            </p>
                          </div>
                        </div>
                        <label className="text-[11px] font-semibold text-[var(--primary)] hover:underline cursor-pointer inline-flex items-center shrink-0">
                          <span>Change File</span>
                          <input
                            type="file"
                            accept="image/*,.pdf,application/pdf"
                            className="hidden"
                            onChange={handleVisitingCardChange}
                          />
                        </label>
                      </div>
                    ) : (
                      <label className="w-full py-3 px-3 rounded-[5px] border border-dashed border-[var(--border)] hover:border-[var(--primary)] text-center text-xs font-medium text-[var(--foreground)] bg-[var(--background)] cursor-pointer flex flex-col items-center justify-center gap-1 transition">
                        <Upload size={16} className="text-[var(--muted-foreground)]" />
                        <span>Click to select visiting card photo or PDF from your device</span>
                        <span className="text-[10px] text-[var(--muted-foreground)]">PNG, JPG, PDF up to 10MB</span>
                        <input
                          type="file"
                          accept="image/*,.pdf,application/pdf"
                          className="hidden"
                          onChange={handleVisitingCardChange}
                        />
                      </label>
                    )}
                  </div>
                )}
              </div>

              {/* Option 2: Enter Details for Card Design */}
              <div
                onClick={() => {
                  setDesignOption("custom_details");
                  setErrorMsg(null);
                }}
                className={`p-4 rounded-[5px] border transition-all cursor-pointer ${
                  designOption === "custom_details"
                    ? "border-[var(--primary)] bg-[var(--accent)]/50 ring-1 ring-[var(--primary)]/30 shadow-xs"
                    : "border-[var(--border)] bg-[var(--card)] hover:border-[var(--primary)]/60 hover:bg-[var(--accent)]/30"
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="h-10 w-10 rounded-[5px] bg-[var(--accent)] border border-[var(--border)] flex items-center justify-center text-[var(--foreground)] shrink-0 mt-0.5">
                      <Building2 size={18} className="text-[var(--primary)]" />
                    </div>
                    <div className="space-y-1">
                      <p className="text-xs font-semibold text-[var(--foreground)]">
                        Enter Details for Card Design
                      </p>
                      <p className="text-[11px] text-[var(--muted-foreground)] leading-relaxed">
                        Fill in your company & contact details and upload your logo. Our design team will format your card.
                      </p>
                    </div>
                  </div>

                  {/* Radio selector circle */}
                  <div
                    className={`h-5 w-5 rounded-full border-2 flex items-center justify-center shrink-0 transition-all mt-0.5 ${
                      designOption === "custom_details"
                        ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "border-[var(--border)]"
                    }`}
                  >
                    {designOption === "custom_details" && <Check size={11} strokeWidth={3} />}
                  </div>
                </div>

                {/* Inline Details Form */}
                {designOption === "custom_details" && (
                  <div
                    className="mt-3 pt-3 border-t border-[var(--border)] space-y-3 cursor-default"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="text-[11px] font-mono font-medium text-[var(--muted-foreground)] uppercase">
                          Company Name *
                        </label>
                        <input
                          type="text"
                          value={cardDetails.companyName}
                          onChange={(e) =>
                            setCardDetails((prev) => ({ ...prev, companyName: e.target.value }))
                          }
                          placeholder="e.g. Acme Studio"
                          className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-3 py-1.5 text-xs text-[var(--foreground)] outline-none focus:border-[var(--primary)]"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-mono font-medium text-[var(--muted-foreground)] uppercase">
                          Owner / Contact Name *
                        </label>
                        <input
                          type="text"
                          value={cardDetails.ownerName}
                          onChange={(e) =>
                            setCardDetails((prev) => ({ ...prev, ownerName: e.target.value }))
                          }
                          placeholder="e.g. Rohan Verma"
                          className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-3 py-1.5 text-xs text-[var(--foreground)] outline-none focus:border-[var(--primary)]"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="text-[11px] font-mono font-medium text-[var(--muted-foreground)] uppercase">
                          Contact Number *
                        </label>
                        <input
                          type="tel"
                          value={cardDetails.contactNumber}
                          onChange={(e) =>
                            setCardDetails((prev) => ({ ...prev, contactNumber: e.target.value }))
                          }
                          placeholder="e.g. +91 98765 43210"
                          className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-3 py-1.5 text-xs text-[var(--foreground)] outline-none focus:border-[var(--primary)]"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-mono font-medium text-[var(--muted-foreground)] uppercase">
                          Company Address *
                        </label>
                        <input
                          type="text"
                          value={cardDetails.companyAddress}
                          onChange={(e) =>
                            setCardDetails((prev) => ({ ...prev, companyAddress: e.target.value }))
                          }
                          placeholder="e.g. #42, MG Road, Bengaluru"
                          className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-3 py-1.5 text-xs text-[var(--foreground)] outline-none focus:border-[var(--primary)]"
                        />
                      </div>
                    </div>

                    {/* Logo Upload Option */}
                    <div className="space-y-1 pt-1">
                      <div className="flex items-center justify-between">
                        <label className="text-[11px] font-mono font-medium text-[var(--muted-foreground)] uppercase">
                          Company Logo (Optional)
                        </label>
                        {logoPreview && (
                          <span className="text-[10px] text-emerald-600 font-medium">Logo selected</span>
                        )}
                      </div>

                      {logoPreview ? (
                        <div className="flex items-center justify-between p-2 rounded-[5px] border border-[var(--border)] bg-[var(--background)]">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <img
                              src={logoPreview}
                              alt="Logo"
                              className="h-8 w-8 object-contain rounded-[4px] border border-[var(--border)] bg-black/5 shrink-0"
                            />
                            <span className="text-xs text-[var(--foreground)] truncate max-w-[160px] sm:max-w-[240px]">
                              {logoFile ? logoFile.name : "Using existing profile logo"}
                            </span>
                          </div>
                          <label className="text-[11px] font-semibold text-[var(--primary)] hover:underline cursor-pointer inline-flex items-center shrink-0">
                            <span>Change Logo</span>
                            <input
                              type="file"
                              accept="image/*"
                              className="hidden"
                              onChange={handleLogoFileChange}
                            />
                          </label>
                        </div>
                      ) : (
                        <label className="w-full py-2.5 px-3 rounded-[5px] border border-dashed border-[var(--border)] hover:border-[var(--primary)] text-center text-xs font-medium text-[var(--foreground)] bg-[var(--background)] cursor-pointer flex items-center justify-center gap-2 transition">
                          <Upload size={14} className="text-[var(--muted-foreground)]" />
                          <span>Click to upload company logo (PNG, JPG, SVG)</span>
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={handleLogoFileChange}
                          />
                        </label>
                      )}
                    </div>

                    {/* Describe anything if you want to suggest us */}
                    <div className="space-y-1 pt-1">
                      <label className="text-[11px] font-mono font-medium text-[var(--muted-foreground)] uppercase">
                        Describe anything if you want to suggest us (Optional)
                      </label>
                      <textarea
                        rows={2}
                        value={cardDetails.designNotes}
                        onChange={(e) =>
                          setCardDetails((prev) => ({ ...prev, designNotes: e.target.value }))
                        }
                        placeholder="e.g. Card color preference, tag line, placement of logo, specific font, or additional details..."
                        className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs text-[var(--foreground)] outline-none focus:border-[var(--primary)] resize-none"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* STEP 2: Shipping & Delivery Address */}
        {step === 2 && (
          <div className="space-y-4">
            <label className="flex items-start sm:items-center gap-3 p-3.5 rounded-[5px] border border-[var(--border)] bg-[var(--accent)]/40 hover:bg-[var(--accent)]/70 cursor-pointer text-xs transition-colors">
              <input
                type="checkbox"
                checked={sameAsProfile}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setSameAsProfile(checked);
                  if (checked) {
                    setShippingData((prev) => ({
                      ...prev,
                      fullName:
                        designOption === "custom_details"
                          ? cardDetails.ownerName.trim() || profile.owner_name || ""
                          : profile.owner_name || profile.business_name || prev.fullName,
                      phone:
                        designOption === "custom_details"
                          ? cardDetails.contactNumber.trim() || profile.phone || ""
                          : profile.phone || prev.phone,
                      street:
                        designOption === "custom_details"
                          ? cardDetails.companyAddress.trim() || profile.address || ""
                          : profile.address || prev.street,
                      city: profile.city || prev.city,
                      pincode: profile.pincode || prev.pincode,
                    }));
                  }
                }}
                className="mt-0.5 sm:mt-0 h-4 w-4 rounded-[3px] border-[var(--border)] text-[var(--primary)] focus:ring-[var(--primary)]/30 accent-[var(--primary)]"
              />
              <div className="flex-1 min-w-0">
                <span className="font-semibold text-[var(--foreground)] block">
                  {designOption === "custom_details"
                    ? "Deliver to details entered in Card Design"
                    : "Same as address in profile"}
                </span>
                <span className="text-[11px] text-[var(--muted-foreground)] block mt-0.5 truncate">
                  {designOption === "custom_details"
                    ? `${cardDetails.companyAddress || "Entered address"}${cardDetails.contactNumber ? ` • ${cardDetails.contactNumber}` : ""}`
                    : profile.address
                    ? `${profile.address}${profile.city ? `, ${profile.city}` : ""}${profile.pincode ? ` - ${profile.pincode}` : ""}${profile.phone ? ` • ${profile.phone}` : ""}`
                    : "Auto-fill courier contact and address from your business profile"}
                </span>
              </div>
            </label>

            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="font-semibold text-[var(--foreground)] text-[11px] font-mono uppercase tracking-wider">
                    Recipient Full Name
                  </label>
                  <input
                    type="text"
                    value={shippingData.fullName}
                    onChange={(e) => {
                      setSameAsProfile(false);
                      setShippingData({ ...shippingData, fullName: e.target.value });
                    }}
                    className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-3.5 py-2.5 outline-none focus:border-[var(--primary)] focus:ring-1 focus:ring-[var(--primary)]/20 transition-all text-xs"
                    placeholder="Enter recipient name"
                  />
                </div>
                <div className="space-y-1">
                  <label className="font-semibold text-[var(--foreground)] text-[11px] font-mono uppercase tracking-wider">
                    Phone (Courier contact)
                  </label>
                  <input
                    type="text"
                    value={shippingData.phone}
                    onChange={(e) => {
                      setSameAsProfile(false);
                      setShippingData({ ...shippingData, phone: e.target.value });
                    }}
                    className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-3.5 py-2.5 outline-none focus:border-[var(--primary)] focus:ring-1 focus:ring-[var(--primary)]/20 transition-all text-xs"
                    placeholder="10-digit mobile number"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-[var(--foreground)] text-[11px] font-mono uppercase tracking-wider">
                  Street Address / Landmark
                </label>
                <textarea
                  rows={2}
                  value={shippingData.street}
                  onChange={(e) => {
                    setSameAsProfile(false);
                    setShippingData({ ...shippingData, street: e.target.value });
                  }}
                  className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-3.5 py-2.5 outline-none focus:border-[var(--primary)] focus:ring-1 focus:ring-[var(--primary)]/20 transition-all text-xs"
                  placeholder="Flat/House number, Building, Street, Area"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="font-semibold text-[var(--foreground)] text-[11px] font-mono uppercase tracking-wider">
                    City
                  </label>
                  <input
                    type="text"
                    value={shippingData.city}
                    onChange={(e) => {
                      setSameAsProfile(false);
                      setShippingData({ ...shippingData, city: e.target.value });
                    }}
                    className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-3.5 py-2.5 outline-none focus:border-[var(--primary)] focus:ring-1 focus:ring-[var(--primary)]/20 transition-all text-xs"
                    placeholder="e.g. Bengaluru"
                  />
                </div>
                <div className="space-y-1">
                  <label className="font-semibold text-[var(--foreground)] text-[11px] font-mono uppercase tracking-wider">
                    PIN Code
                  </label>
                  <input
                    type="text"
                    value={shippingData.pincode}
                    onChange={(e) => {
                      setSameAsProfile(false);
                      setShippingData({ ...shippingData, pincode: e.target.value });
                    }}
                    className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-3.5 py-2.5 outline-none focus:border-[var(--primary)] focus:ring-1 focus:ring-[var(--primary)]/20 transition-all text-xs"
                    placeholder="6-digit PIN code"
                  />
                </div>
              </div>
            </div>

            <BillingFields value={billing} onChange={setBilling} disabled={loading} />
          </div>
        )}

        {/* STEP 3: Payment & Summary */}
        {step === 3 && (
          <div className="space-y-4">
            {/* Primary NFC Cards Quantity Stepper */}
            <div className="rounded-[5px] border border-[var(--border)] bg-[var(--card)] p-4 space-y-2">
              <div className="flex items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5">
                    <CreditCard size={15} className="text-[var(--primary)]" />
                    <span className="font-semibold text-xs text-[var(--foreground)]">
                      Primary NFC Cards
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--muted-foreground)]">
                    1 card included. Extra cards for office, wallet, or car at ₹500/each.
                  </p>
                </div>
                <div className="flex items-center gap-2 border border-[var(--border)] rounded-[5px] bg-[var(--background)] px-2.5 py-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => setPrimaryCardQuantity((q) => Math.max(1, q - 1))}
                    disabled={primaryCardQuantity <= 1 || loading}
                    className="p-1 rounded-[4px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--accent)] disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed transition"
                    aria-label="Decrease primary cards"
                  >
                    <Minus size={13} />
                  </button>
                  <span className="w-6 text-center font-mono font-bold text-xs text-[var(--foreground)]">
                    {primaryCardQuantity}
                  </span>
                  <button
                    type="button"
                    onClick={() => setPrimaryCardQuantity((q) => Math.min(20, q + 1))}
                    disabled={primaryCardQuantity >= 20 || loading}
                    className="p-1 rounded-[4px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--accent)] disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed transition"
                    aria-label="Increase primary cards"
                  >
                    <Plus size={13} />
                  </button>
                </div>
              </div>

              {extraPrimaryCards > 0 && (
                <div className="flex items-center justify-between text-[11px] pt-1.5 border-t border-[var(--border)] text-[var(--muted-foreground)]">
                  <span>Additional Primary Cards ({extraPrimaryCards} × ₹500):</span>
                  <span className="font-mono font-semibold text-[var(--foreground)]">
                    +₹{extraCost.toLocaleString("en-IN")}
                  </span>
                </div>
              )}
            </div>

            <div className="rounded-[5px] border border-[var(--border)] bg-[var(--accent)]/30 p-4 space-y-3">
              <div className="flex items-center justify-between border-b border-[var(--border)] pb-2 text-xs">
                <div>
                  <span className="font-semibold text-[var(--foreground)] block">Pro Membership (1 Year)</span>
                  <span className="text-[11px] text-[var(--muted-foreground)]">Custom vanity profile URL & premium features</span>
                </div>
                <span className="font-mono font-bold text-[var(--foreground)]">₹1,999</span>
              </div>

              <div className="flex items-center justify-between border-b border-[var(--border)] pb-2 text-xs">
                <div>
                  <span className="font-semibold text-[var(--foreground)] block">
                    {primaryCardQuantity === 1
                      ? "Custom NFC Physical Card (1 Included)"
                      : `Custom NFC Physical Cards (${primaryCardQuantity} Cards)`}
                  </span>
                  <span className="text-[11px] text-[var(--muted-foreground)]">
                    {primaryCardQuantity === 1
                      ? "Tap-to-share contactless business card included"
                      : `1 included + ${extraPrimaryCards} additional @ ₹500/ea`}
                  </span>
                </div>
                <span className="font-mono font-bold text-[var(--foreground)]">
                  {extraPrimaryCards > 0 ? `+₹${extraCost.toLocaleString("en-IN")}` : "Included"}
                </span>
              </div>

              <div className="flex items-center justify-between border-b border-[var(--border)] pb-2 text-xs">
                <span className="text-[var(--muted-foreground)]">Card Design</span>
                <span className="font-medium text-[var(--foreground)] text-right max-w-[240px] truncate">
                  {designOption === "upload_card"
                    ? `Existing Card (${visitingCardFile?.name || "Uploaded File"})`
                    : `Custom Details (${cardDetails.companyName}${logoPreview ? " • Logo attached" : ""})`}
                </span>
              </div>

              <div className="flex items-center justify-between border-b border-[var(--border)] pb-2 text-xs">
                <span className="text-[var(--muted-foreground)]">Delivery Address</span>
                <span className="font-medium text-[var(--foreground)] truncate max-w-[220px]">
                  {shippingData.city ? `${shippingData.city}, ${shippingData.pincode}` : shippingData.street}
                </span>
              </div>

              {/* Referral Coupon Applied or Expandable Form */}
              {appliedCoupon || isPreApplied ? (
                <div className="flex items-center justify-between border-b border-[var(--border)] pb-2 text-xs">
                  <div className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-semibold">
                    <CheckCircle2 size={13} />
                    <span>Referral Discount ({appliedCoupon || profile.referred_by_code || "Referral"} applied)</span>
                  </div>
                  <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">-₹{couponDiscount}</span>
                </div>
              ) : (
                <div className="border-b border-[var(--border)] pb-2 text-xs">
                  {!isCouponExpanded ? (
                    <button
                      type="button"
                      onClick={() => setIsCouponExpanded(true)}
                      className="font-semibold text-xs text-[var(--foreground)] hover:underline flex items-center gap-1.5 cursor-pointer"
                    >
                      <span>Have referral? Apply code</span>
                    </button>
                  ) : (
                    <div className="space-y-2 pt-1">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-mono font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                          Apply Referral Code
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setIsCouponExpanded(false);
                            setCouponError(null);
                          }}
                          className="text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={couponInput}
                          onChange={(e) => setCouponInput(e.target.value.toUpperCase().trim())}
                          placeholder="e.g. ABC200, ABC300, ABC500"
                          className="flex-1 rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-3 py-1.5 text-xs font-mono font-bold uppercase tracking-wider outline-none focus:border-[var(--primary)]"
                        />
                        <button
                          type="button"
                          disabled={validatingCoupon || !couponInput.trim()}
                          onClick={handleApplyCoupon}
                          className="px-3 py-1.5 rounded-[5px] bg-[var(--foreground)] text-[var(--background)] text-xs font-semibold hover:opacity-90 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed transition"
                        >
                          {validatingCoupon ? <Loader2 size={12} className="animate-spin" /> : "Apply"}
                        </button>
                      </div>
                      {couponError && (
                        <p className="text-[11px] text-rose-500 font-medium">{couponError}</p>
                      )}
                    </div>
                  )}
                </div>
              )}

              <PriceBreakdown quote={quote} />
            </div>

            <div className="flex items-center gap-2 text-[11px] text-[var(--muted-foreground)]">
              <ShieldCheck size={16} className="text-emerald-500 shrink-0" />
              <span>100% Safe & Secure Payment</span>
            </div>
          </div>
        )}
        </div>

        {/* Pinned Modal Footer */}
        <div className="p-3.5 pb-safe sm:p-4 border-t border-[var(--border)] bg-[var(--card)] shrink-0 flex items-center justify-between gap-3">
          {step === 1 ? (
            <>
              <button
                type="button"
                onClick={onClose}
                disabled={loading}
                className="px-4 py-2 rounded-[5px] text-xs font-semibold text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--accent)] transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={goToStep2}
                disabled={loading}
                className="flex items-center gap-2 px-5 py-2.5 rounded-[5px] bg-[var(--primary)] text-[var(--primary-foreground)] font-semibold text-xs shadow-xs hover:opacity-90 active:scale-[0.98] transition-all cursor-pointer"
              >
                <span>Continue to Shipping</span>
                <ArrowRight size={14} />
              </button>
            </>
          ) : step === 2 ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setStep(1);
                  scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                }}
                disabled={loading}
                className="flex items-center gap-1.5 px-4 py-2 rounded-[5px] text-xs font-semibold text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--accent)] transition-colors cursor-pointer"
              >
                <ArrowLeft size={14} />
                <span>Back</span>
              </button>
              <button
                type="button"
                onClick={goToStep3}
                disabled={loading}
                className="flex items-center gap-2 px-5 py-2.5 rounded-[5px] bg-[var(--primary)] text-[var(--primary-foreground)] font-semibold text-xs shadow-xs hover:opacity-90 active:scale-[0.98] transition-all cursor-pointer"
              >
                <span>Review & Pay</span>
                <ArrowRight size={14} />
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setStep(2);
                  scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                }}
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
                className="flex items-center gap-2 px-6 py-2.5 rounded-[5px] bg-[var(--primary)] text-[var(--primary-foreground)] font-semibold text-xs shadow-xs hover:opacity-90 active:scale-[0.98] transition-all disabled:opacity-50 cursor-pointer"
              >
                {loading ? (
                  <>
                    <Loader2 size={15} className="animate-spin" />
                    <span>Processing Order...</span>
                  </>
                ) : (
                  <>
                    <CreditCard size={15} />
                    <span>Pay {formatRupees(totalAmount)}</span>
                  </>
                )}
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
