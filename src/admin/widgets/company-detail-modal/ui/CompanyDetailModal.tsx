"use client";

import React, { useState, useEffect } from "react";
import {
  Phone,
  Calendar,
  Users,
  Trash2,
  ExternalLink,
  Clock,
  Search,
  Loader2,
  Check,
  CheckCircle2,
  QrCode,
  Copy,
  Download,
  Lock,
  MessageCircle,
  ArrowLeft,
  ChevronRight,
} from "lucide-react";
import { Modal } from "@/admin/shared/ui/Modal";
import { Badge } from "@/admin/shared/ui/Badge";
import { Button } from "@/admin/shared/ui/Button";
import {
  formatDate,
  formatDateInput,
  getDaysRemaining,
} from "@/admin/shared/lib/formatters";
import {
  fetchCompanyDetails,
  updateCompanyValidity,
  updateEmployeeValidity,
  updateCompanyCardProcessStep,
  updateEmployeeCardProcessStep,
  invalidateCompanyDetailsCache,
} from "@/admin/entities/company/api/company-api";
import type {
  Company,
  CompanyWithEmployees,
  SubscriptionPlanType,
} from "@/admin/entities/company/model/types";
import { CompanyQrCardRow } from "./CompanyQrCardRow";
import { CompanyInvoices } from "./CompanyInvoices";
import { buildPublicCardUrl } from "@/admin/shared/lib/card-urls";
import {
  applyMilestoneWithAttribution,
  cascadedMilestoneKeys,
  type CardProcessStepKey,
  type StaffRole,
} from "@/lib/fulfillment/state-machine";

interface CompanyDetailModalProps {
  company: Company | null;
  isOpen: boolean;
  onClose: () => void;
  onRefresh?: (options?: { silent?: boolean }) => void;
  onUpdateCompany?: (updated: Partial<Company> & { id: string }) => void;
  onDeleteRequest?: (company: Company) => void;
  readOnly?: boolean;
  userRole?: "admin" | "designer";
  initialTab?: "status" | "overview" | "subscription" | "employees" | "qrcodes";
  /** Open straight on this team member's card status (Team Members tab). */
  initialEmployeeId?: string;
  /** Label for the button that closes the details and returns to where the admin came from. */
  backLabel?: string;
}

export const CompanyDetailModal: React.FC<CompanyDetailModalProps> = ({
  company,
  isOpen,
  onClose,
  onRefresh,
  onUpdateCompany,
  onDeleteRequest,
  readOnly = false,
  userRole = "admin",
  initialTab,
  initialEmployeeId,
  backLabel,
}) => {
  const isDesignerMode = userRole === "designer";
  const isReadOnlySubscription = readOnly || isDesignerMode;
  const canToggleMilestone = (stepKey: string) => {
    if (readOnly && !isDesignerMode) return false;
    if (isDesignerMode) {
      return ["card_printed_approved", "card_posted", "card_delivered"].includes(stepKey);
    }
    return true;
  };
  const [details, setDetails] = useState<CompanyWithEmployees | null>(null);
  const [loading, setLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<"status" | "overview" | "subscription" | "employees" | "qrcodes">("status");

  // Plan and Date Form state for Company
  const [editPlan, setEditPlan] = useState<SubscriptionPlanType>("free");
  const [editStartDate, setEditStartDate] = useState<string>("");
  const [editExpiryDate, setEditExpiryDate] = useState<string>("");

  // Search in team tab & QR tab
  const [empSearch, setEmpSearch] = useState<string>("");
  const [qrSearch, setQrSearch] = useState<string>("");

  // Save Feedback State
  const [savedSuccess, setSavedSuccess] = useState<boolean>(false);

  // State for updating an individual employee plan
  const [updatingEmpId, setUpdatingEmpId] = useState<string | null>(null);

  // State for toggling lifecycle milestone
  const [togglingMilestoneKey, setTogglingMilestoneKey] = useState<string | null>(null);

  // State for scheduling CRM follow-up
  const [followupDate, setFollowupDate] = useState<string>(() => {
    const tmr = new Date(Date.now() + 86_400_000);
    return tmr.toISOString().slice(0, 10);
  });
  const [followupNote, setFollowupNote] = useState<string>("");
  const [savingFollowup, setSavingFollowup] = useState<boolean>(false);
  const [followupFeedback, setFollowupFeedback] = useState<string | null>(null);

  // Team member whose card status is open in the Team Members tab (null = the list).
  const [statusEmployeeId, setStatusEmployeeId] = useState<string | null>(null);

  // State for milestone confirmation modal (employeeId set = a team member's step)
  const [confirmStepModal, setConfirmStepModal] = useState<{
    employeeId?: string;
    stepKey: string;
    title: string;
    targetCompleted: boolean;
  } | null>(null);

  // Welcome Greetings Modal state
  const [showGreetingModal, setShowGreetingModal] = useState<boolean>(false);
  const [customGreetingText, setCustomGreetingText] = useState<string>("");
  const [autoMarkGreetingOnSend, setAutoMarkGreetingOnSend] = useState<boolean>(true);
  const [copiedGreeting, setCopiedGreeting] = useState<boolean>(false);

  // Instantly initialize form values & details from company props (0ms wait)
  useEffect(() => {
    if (company && isOpen) {
      setStatusEmployeeId(initialEmployeeId || null);
      if (initialEmployeeId) {
        setActiveTab("employees");
      } else if (initialTab && !(isReadOnlySubscription && initialTab === "subscription")) {
        setActiveTab(initialTab);
      } else if (company.subscriptionPlan === "free") {
        setActiveTab("overview");
      } else {
        setActiveTab("status");
      }
      const activePlan: SubscriptionPlanType = company.subscriptionPlan || "free";
      setEditPlan(activePlan);
      setEditStartDate(activePlan !== "free" ? formatDateInput(company.subscriptionStartedAt) : "");
      setEditExpiryDate(activePlan !== "free" ? formatDateInput(company.membershipExpiresAt) : "");

      // Synchronously seed details from company props with pre-loaded employees so UI renders immediately (0ms!)
      setDetails((prev) => {
        if (prev && prev.id === company.id && prev.employees && prev.employees.length > 0) return prev;
        return {
          ...company,
          employees: (company as CompanyWithEmployees).employees || prev?.employees || [],
        };
      });

      // Background fetch for team members and fresh database status
      let isCancelled = false;
      setLoading(true);
      fetchCompanyDetails(company.id)
        .then((data) => {
          if (isCancelled) return;
          setDetails((prev) => ({
            ...data,
            employees: (data.employees && data.employees.length > 0) ? data.employees : (prev?.employees || []),
          }));
          // Only sync plan if company.subscriptionPlan was genuinely different on server
          if (data.subscriptionPlan && data.subscriptionPlan !== company.subscriptionPlan) {
            setEditPlan(data.subscriptionPlan);
            if (data.subscriptionPlan !== "free") {
              setEditStartDate(formatDateInput(data.subscriptionStartedAt));
              setEditExpiryDate(formatDateInput(data.membershipExpiresAt));
            }
          }
        })
        .catch((err) => {
          if (!isCancelled) console.error("Failed to load company details:", err);
        })
        .finally(() => {
          if (!isCancelled) setLoading(false);
        });

      return () => {
        isCancelled = true;
      };
    } else if (!isOpen) {
      setDetails(null);
      setSavedSuccess(false);
    }
  }, [company, isOpen, initialTab, initialEmployeeId]);

  if (!company) return null;

  const current = details || {
    ...company,
    employees: [],
  };

  const validity = getDaysRemaining(current.membershipExpiresAt, current.subscriptionPlan);
  const isExpired =
    !validity.isLifetime &&
    (validity.isExpired ||
      current.status === "expired" ||
      (current.membershipExpiresAt ? new Date(current.membershipExpiresAt).getTime() <= Date.now() : false));
  const teamCount = current.employees?.length || 0;

  // Dynamic Ready-made Welcome Greeting parameters
  const recipientName = current.ownerName || current.businessName || "there";
  const cardSlug = current.username || current.slug || "";
  const cardLink = cardSlug ? `https://nammainfo.in/${cardSlug}` : "https://nammainfo.in";
  const rawRecipientPhone = (current.phone || current.phoneNumber || "").replace(/\D/g, "");
  const cleanRecipientPhone = rawRecipientPhone.length === 10 ? `91${rawRecipientPhone}` : rawRecipientPhone;

  const defaultGreetingMessage = `Hey ${recipientName}
Greetings from nammainfo.in
Thank you for showing interest in NFC & QR Code based smart visiting card. 
We are delighted to inform you that your 100 days free trial is approved and you can use all pro features. 
thanks again for the support. 
We believe you ll like what we have created for you.

Happy networking.

${cardLink}

Requesting you to send us your visiting card design along with your company logo soft copy so that we can issue your smart card. NO DESIGNS? NO WORRY. let us know and we ll design one for you. 

Eagerly waiting for your response.`;

  const effectiveGreeting = customGreetingText || defaultGreetingMessage;

  const handleSendGreeting = (textToSend = effectiveGreeting) => {
    if (!cleanRecipientPhone) {
      alert("No phone number found on this profile to send WhatsApp greeting.");
      return;
    }
    const webWaUrl = `https://web.whatsapp.com/send?phone=${cleanRecipientPhone}&text=${encodeURIComponent(textToSend)}`;
    window.open(webWaUrl, "_blank", "noopener,noreferrer");

    if (autoMarkGreetingOnSend) {
      handleToggleMilestoneStep("greetings_sent", true);
    }
    setShowGreetingModal(false);
  };

  const handleSendGreetingViaWaMe = (textToSend = effectiveGreeting) => {
    if (!cleanRecipientPhone) {
      alert("No phone number found on this profile to send WhatsApp greeting.");
      return;
    }
    const waMeUrl = `https://wa.me/${cleanRecipientPhone}?text=${encodeURIComponent(textToSend)}`;
    window.open(waMeUrl, "_blank", "noopener,noreferrer");

    if (autoMarkGreetingOnSend) {
      handleToggleMilestoneStep("greetings_sent", true);
    }
    setShowGreetingModal(false);
  };

  // Helper: exactly 1 year later (e.g. 2026-10-21 -> 2027-10-21)
  const calculateOneYearLater = (dateStr: string): string => {
    if (!dateStr || !dateStr.includes("-")) return "";
    const [y, m, d] = dateStr.split("-").map(Number);
    if (!y || !m || !d) return "";
    if (m === 2 && d === 29) {
      const nextY = y + 1;
      const isLeap = (nextY % 4 === 0 && nextY % 100 !== 0) || (nextY % 400 === 0);
      return `${nextY}-02-${isLeap ? "29" : "28"}`;
    }
    const nextY = y + 1;
    const mm = String(m).padStart(2, "0");
    const dd = String(d).padStart(2, "0");
    return `${nextY}-${mm}-${dd}`;
  };

  // Plan Selection handler
  const handlePlanSelect = (newPlan: SubscriptionPlanType) => {
    setEditPlan(newPlan);
    const today = new Date().toISOString().split("T")[0];
    const start = editStartDate || today;
    if (newPlan === "pro") {
      setEditStartDate(start);
      if (!editExpiryDate) {
        setEditExpiryDate(calculateOneYearLater(start));
      }
    } else if (newPlan === "trial") {
      setEditStartDate(start);
      // 100-day countdown starting from start day: ends at 23:59:59 on day 100 (start + 99 days)
      const trialDaysMs = 99 * 24 * 60 * 60 * 1000;
      const exp = new Date(new Date(start).getTime() + trialDaysMs).toISOString().split("T")[0];
      setEditExpiryDate(exp);
    } else if (newPlan === "free") {
      setEditStartDate("");
      setEditExpiryDate("");
    }
  };

  // Start Date change handler: automatically sets expiry date to 1 year later
  const handleStartDateChange = (val: string) => {
    setEditStartDate(val);
    if (val) {
      if (editPlan === "trial") {
        // 100-day countdown starting from start day: ends at 23:59:59 on day 100 (start + 99 days)
        const trialDaysMs = 99 * 24 * 60 * 60 * 1000;
        const exp = new Date(new Date(val).getTime() + trialDaysMs).toISOString().split("T")[0];
        setEditExpiryDate(exp);
      } else {
        setEditExpiryDate(calculateOneYearLater(val));
      }
    }
  };

  // Direct Save Company Plan & Dates
  const handleSaveCompanyPlan = async () => {
    if (isReadOnlySubscription) return;
    const finalExpiry = editPlan === "free"
      ? null
      : editExpiryDate
      ? new Date(`${editExpiryDate}T23:59:59.000Z`).toISOString()
      : null;

    const finalStart = editPlan === "free"
      ? null
      : editStartDate
      ? new Date(`${editStartDate}T00:00:00.000Z`).toISOString()
      : null;

    setActionLoading(true);
    try {
      await updateCompanyValidity(current.id, {
        subscriptionPlan: editPlan,
        subscriptionStartedAt: finalStart,
        membershipExpiresAt: finalExpiry,
        primaryCardCount: editPlan === "free" ? 0 : 1,
      });

      const isFuture = finalExpiry ? new Date(finalExpiry).getTime() > Date.now() : true;
      const newStatus = current.status === "suspended" ? "suspended" : (editPlan === "free" || isFuture ? "active" : "expired");

      const updatedEmployees = (current.employees || []).map((e) => ({
        ...e,
        // If company is set to free, team becomes free; if pro/trial, keep existing team allocation
        isPremium: editPlan === "free" ? false : e.isPremium,
        subscriptionStartedAt: editPlan === "free" ? null : (e.isPremium ? finalStart : e.subscriptionStartedAt),
        subscriptionExpiresAt: editPlan === "free" ? null : (e.isPremium ? finalExpiry : e.subscriptionExpiresAt),
      }));
      const premiumCount = updatedEmployees.filter((e) => e.isPremium).length;
      const primaryCount = editPlan === "free" ? 0 : 1;

      setDetails((prev) => {
        if (!prev) return null;
        return {
          ...prev,
          status: newStatus,
          subscriptionPlan: editPlan,
          subscriptionStartedAt: finalStart,
          membershipExpiresAt: finalExpiry,
          primaryCardCount: primaryCount,
          totalCardsIssued: primaryCount + premiumCount,
          employees: updatedEmployees,
        };
      });

      setEditStartDate(finalStart ? formatDateInput(finalStart) : "");
      setEditExpiryDate(finalExpiry ? formatDateInput(finalExpiry) : "");

      // Optimistically update company in parent table immediately (0ms delay)
      if (onUpdateCompany) {
        onUpdateCompany({
          id: current.id,
          subscriptionPlan: editPlan,
          subscriptionStartedAt: finalStart,
          membershipExpiresAt: finalExpiry,
          status: newStatus,
          primaryCardCount: primaryCount,
          employees: updatedEmployees,
        });
      }

      setSavedSuccess(true);
      setTimeout(() => setSavedSuccess(false), 2500);

      // Silent sync with backend without showing full-screen table reload
      if (onRefresh) {
        onRefresh({ silent: true });
      }
    } catch (err: any) {
      alert(`Failed to update validity: ${err.message}`);
    } finally {
      setActionLoading(false);
    }
  };

  // Individual employee plan toggle (Free Plan vs Pro Plan vs Free Trial)
  const handleEmployeePlanChange = async (employeeId: string, newPlan: "pro" | "trial" | "free") => {
    if (isReadOnlySubscription) return;
    if (newPlan !== "free" && current.subscriptionPlan === "free") {
      alert("This company is currently on the Free Plan. Please upgrade the company to Pro Plan or Free Trial first in the 'Subscription & Validity' tab before assigning card plans to team members.");
      return;
    }

    setUpdatingEmpId(employeeId);
    try {
      const isPremium = newPlan !== "free";
      const start = isPremium ? (current.subscriptionStartedAt || new Date().toISOString()) : null;
      const expiry = isPremium ? (current.membershipExpiresAt || `${calculateOneYearLater(new Date().toISOString().split("T")[0])}T23:59:59.000Z`) : null;

      await updateEmployeeValidity(employeeId, {
        plan: newPlan,
        isPremium,
        subscriptionStartedAt: start,
        subscriptionExpiresAt: expiry,
      });

      const updatedEmployees = (current.employees || []).map((e) =>
        e.id === employeeId
          ? {
              ...e,
              plan: newPlan,
              isPremium,
              subscriptionStartedAt: start,
              subscriptionExpiresAt: expiry,
            }
          : e
      );
      const premiumCount = updatedEmployees.filter((e) => e.isPremium).length;
      const primaryCount = current.subscriptionPlan !== "free" ? 1 : 0;

      setDetails((prev) => {
        if (!prev) return null;
        return {
          ...prev,
          employees: updatedEmployees,
          totalCardsIssued: primaryCount + premiumCount,
        };
      });

      if (onUpdateCompany) {
        onUpdateCompany({
          id: current.id,
          employees: updatedEmployees,
        });
      }

      onRefresh?.({ silent: true });
    } catch (err: any) {
      alert(`Failed to update team member plan: ${err.message}`);
    } finally {
      setUpdatingEmpId(null);
    }
  };

  // Toggle individual lifecycle process milestone step
  const handleToggleMilestoneStep = async (stepKey: string, completed: boolean) => {
    if (!canToggleMilestone(stepKey)) return;
    setTogglingMilestoneKey(stepKey);
    const nowIso = new Date().toISOString();
    const existingProcess = current.cardProcess || {};
    const actor = { role: userRole as StaffRole };
    // Earlier open steps are marked too, and later ones cleared on revert (same rule as the server).
    const updatedProcess = applyMilestoneWithAttribution(
      existingProcess,
      stepKey as CardProcessStepKey,
      completed,
      actor,
      nowIso,
      current.subscriptionPlan
    );

    // Team cards bought together with the primary card follow its status (the server does the same).
    const existingEmployees = current.employees || [];
    const mirroredEmployees = existingEmployees.map((e) =>
      e.boughtWithPrimary
        ? {
            ...e,
            cardProcess: applyMilestoneWithAttribution(
              e.cardProcess || {},
              stepKey as CardProcessStepKey,
              completed,
              actor,
              nowIso,
              e.plan
            ),
          }
        : e
    );

    // Optimistic UI update
    setDetails((prev) => (prev ? { ...prev, cardProcess: updatedProcess, employees: mirroredEmployees } : null));

    try {
      const res = await updateCompanyCardProcessStep(current.id, stepKey, completed, completed ? nowIso : undefined);
      const finalProcess = res.cardProcess || updatedProcess;
      setDetails((prev) => (prev ? { ...prev, cardProcess: finalProcess } : null));

      // Patch the row in the companies list in place. No full list reload: that
      // re-downloads every company just to reflect one changed milestone.
      if (onUpdateCompany) {
        onUpdateCompany({
          id: current.id,
          cardProcess: finalProcess,
        });
      } else {
        onRefresh?.({ silent: true });
      }
    } catch (err: any) {
      alert(`Failed to update milestone: ${err.message}`);
      setDetails((prev) => (prev ? { ...prev, cardProcess: existingProcess, employees: existingEmployees } : null));
    } finally {
      setTogglingMilestoneKey(null);
    }
  };

  // Toggle one card status step for a single team member
  const handleToggleEmployeeStep = async (employeeId: string, stepKey: string, completed: boolean) => {
    if (!canToggleMilestone(stepKey)) return;
    const toggleKey = `${employeeId}:${stepKey}`;
    setTogglingMilestoneKey(toggleKey);
    const nowIso = new Date().toISOString();
    const employees = current.employees || [];
    const target = employees.find((e) => e.id === employeeId);
    const existingProcess = target?.cardProcess || {};
    const optimistic = applyMilestoneWithAttribution(
      existingProcess,
      stepKey as CardProcessStepKey,
      completed,
      { role: userRole as StaffRole },
      nowIso,
      target?.plan
    );
    const setEmployeeProcess = (process: Record<string, any>) =>
      setDetails((prev) =>
        prev
          ? {
              ...prev,
              employees: (prev.employees || []).map((e) => (e.id === employeeId ? { ...e, cardProcess: process } : e)),
            }
          : null
      );

    setEmployeeProcess(optimistic);
    try {
      const res = await updateEmployeeCardProcessStep(current.id, employeeId, stepKey, completed, completed ? nowIso : undefined);
      setEmployeeProcess(res.cardProcess || optimistic);
    } catch (err: any) {
      alert(`Failed to update team member status: ${err.message}`);
      setEmployeeProcess(existingProcess);
    } finally {
      setTogglingMilestoneKey(null);
    }
  };

  const handleScheduleFollowup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!followupDate || !followupNote.trim()) return;
    setSavingFollowup(true);
    setFollowupFeedback(null);
    try {
      const res = await fetch("/api/staff/followups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          profileId: current.id,
          dueAt: new Date(`${followupDate}T09:00:00`).toISOString(),
          followupType: "custom",
          notes: followupNote.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to schedule follow-up");
      setFollowupNote("");
      setFollowupFeedback("Follow-up scheduled and added to Operational Radar.");
      if (onUpdateCompany) {
        onUpdateCompany({
          id: current.id,
          nextFollowupAt: new Date(`${followupDate}T09:00:00`).toISOString(),
          nextFollowupNote: followupNote.trim(),
        });
      }
      onRefresh?.({ silent: true });
    } catch (err: any) {
      setFollowupFeedback(err.message || "Failed to schedule follow-up");
    } finally {
      setSavingFollowup(false);
    }
  };

  const formatStepTimestamp = (updatedAt?: string | null) => {
    if (!updatedAt) return "";
    try {
      const d = new Date(updatedAt);
      if (isNaN(d.getTime())) return "";
      return `Updated on ${d.toLocaleDateString("en-IN", {
        day: "numeric",
        month: "short",
        year: "numeric",
      })}, ${d.toLocaleTimeString("en-IN", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
      })}`;
    } catch {
      return "";
    }
  };

  // Lifecycle steps for Direct Pro Plan (starts at Pro active, then all card manufacturing and delivery milestones)
  const PRO_LIFECYCLE_STEPS = [
    {
      key: "pro_active",
      title: "Pro active",
      description: "Customer upgraded to commercial Pro plan",
      isAuto: true,
      fallbackDate: current.subscriptionStartedAt || current.createdAt,
    },
    {
      key: "customer_responded_designing",
      title: "Customer responded and card sent to designer",
      description: "Customer requirements gathered and card queued in Designer Studio",
    },
    {
      key: "card_printed_approved",
      title: "Card printed customer approved ready for dispatch",
      description: "Physical card printed and customer design approved",
    },
    {
      key: "card_posted",
      title: "Card posted",
      description: "Dispatched via courier (delivery within 5–7 working days)",
    },
    {
      key: "card_delivered",
      title: "Card delivered",
      description: "Physical card delivered to customer (admin marked or customer confirmed)",
    },
  ];

  // Lifecycle steps for 100-Day Free Trial (onboarding greeting, card fulfillment, 30/60/90-day follow-ups, and eventual Pro activation)
  const TRIAL_LIFECYCLE_STEPS = [
    {
      key: "greetings_sent",
      title: "Greetings message sent",
      description: "Welcome WhatsApp greeting sent upon Free Trial onboarding",
      isAuto: false,
    },
    {
      key: "customer_responded_designing",
      title: "Customer responded and card sent to designer",
      description: "Customer requirements gathered and card queued in Designer Studio",
    },
    {
      key: "card_printed_approved",
      title: "Card printed customer approved ready for dispatch",
      description: "Physical card printed and customer design approved",
    },
    {
      key: "card_posted",
      title: "Card posted",
      description: "Dispatched via courier (delivery within 5–7 working days)",
    },
    {
      key: "card_delivered",
      title: "Card delivered",
      description: "Physical card delivered to customer (admin marked or customer confirmed)",
    },
    {
      key: "followup_1_done",
      title: "After 30 days 1st follow-up done",
      description: "Day 30 milestone check-in and usage feedback",
    },
    {
      key: "followup_2_done",
      title: "After 60 days second follow-up done",
      description: "Day 60 milestone check-in and review",
    },
    {
      key: "followup_3_done",
      title: "After 90 days third follow-up done",
      description: "Day 90 milestone check-in prior to expiration",
    },
    {
      key: "pro_active",
      title: "Pro active",
      description: "Customer upgraded to commercial Pro plan",
      isAuto: false,
      fallbackDate: current.subscriptionStartedAt,
    },
  ];

  const activeSteps = current.subscriptionPlan === "pro"
    ? PRO_LIFECYCLE_STEPS
    : TRIAL_LIFECYCLE_STEPS;

  // Team member card status: same steps as the company, chosen by the member's own plan.
  const statusEmployee = statusEmployeeId
    ? (current.employees || []).find((e) => e.id === statusEmployeeId) || null
    : null;
  const showEmployeeStatus = Boolean(statusEmployeeId) && (Boolean(statusEmployee) || loading);
  const employeeStepsFor = (emp: NonNullable<typeof statusEmployee>) =>
    (emp.plan === "trial" ? TRIAL_LIFECYCLE_STEPS : PRO_LIFECYCLE_STEPS).map((step) =>
      step.key === "pro_active" ? { ...step, fallbackDate: emp.subscriptionStartedAt || step.fallbackDate } : step
    );
  const employeeStepDone = (emp: NonNullable<typeof statusEmployee>, step: { key: string; isAuto?: boolean }) => {
    const data = emp.cardProcess?.[step.key];
    return Boolean(data?.completed || (step.isAuto && data?.completed !== false));
  };

  return (
    <>
      <Modal isOpen={isOpen} onClose={onClose} maxWidth="3xl">
        <div className="space-y-5">
          {/* Modal Header */}
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[5px] bg-[var(--accent)] font-headline text-base font-bold text-[var(--foreground)] border border-[var(--border)]">
                {current.avatarUrl ? (
                  <img
                    src={current.avatarUrl}
                    alt=""
                    className="h-full w-full rounded-[5px] object-cover"
                  />
                ) : (
                  current.businessName.charAt(0).toUpperCase()
                )}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="font-headline text-base sm:text-lg font-bold text-[var(--foreground)] truncate">
                    {current.businessName}
                  </h3>
                  {current.username && (
                    <a
                      href={`/${current.username}`}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center gap-1 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)] shrink-0"
                    >
                      <span>@{current.username}</span>
                      <ExternalLink size={12} />
                    </a>
                  )}
                </div>
                <p className="text-xs text-[var(--muted-foreground)] truncate">
                  Owner: <span className="font-medium text-[var(--foreground)]">{current.ownerName}</span>
                  {current.email && ` • ${current.email}`}
                  {typeof current.profileCompletionPercentage === "number" && ` • Profile ${current.profileCompletionPercentage}%`}
                </p>
              </div>
            </div>

            <div className="shrink-0">
              <Badge
                variant={
                  isExpired
                    ? "free"
                    : current.subscriptionPlan === "pro"
                    ? "pro"
                    : current.subscriptionPlan === "trial"
                    ? "trial"
                    : "free"
                }
              >
                {isExpired
                  ? "Free Plan (Expired)"
                  : current.subscriptionPlan === "pro"
                  ? "Pro Plan"
                  : current.subscriptionPlan === "trial"
                  ? "Free Trial"
                  : "Free Plan"}
              </Badge>
            </div>
          </div>

          {/* Tab Navigation with sleek overflow and hidden horizontal scrollbar */}
          <div className="flex border-b border-[var(--border)] overflow-x-auto no-scrollbar [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden gap-0.5 sm:gap-1">
            <button
              onClick={() => setActiveTab("status")}
              className={`border-b-2 px-3 py-2 text-xs font-semibold uppercase tracking-wider transition-all whitespace-nowrap flex items-center gap-1.5 ${
                activeTab === "status"
                  ? "border-[var(--foreground)] text-[var(--foreground)]"
                  : "border-transparent text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
            >
              <span>Status</span>
              {(current.subscriptionPlan === "free" || isExpired) && (
                <Lock size={11} className="text-[var(--muted-foreground)]" />
              )}
            </button>
            <button
              onClick={() => setActiveTab("overview")}
              className={`border-b-2 px-3 py-2 text-xs font-semibold uppercase tracking-wider transition-all whitespace-nowrap ${
                activeTab === "overview"
                  ? "border-[var(--foreground)] text-[var(--foreground)]"
                  : "border-transparent text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
            >
              Overview & Details
            </button>
            {!isReadOnlySubscription && (
              <button
                onClick={() => setActiveTab("subscription")}
                className={`border-b-2 px-3 py-2 text-xs font-semibold uppercase tracking-wider transition-all whitespace-nowrap ${
                  activeTab === "subscription"
                    ? "border-[var(--foreground)] text-[var(--foreground)]"
                    : "border-transparent text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                }`}
              >
                Subscription & Validity
              </button>
            )}
            <button
              onClick={() => {
                setActiveTab("employees");
                setStatusEmployeeId(null);
              }}
              className={`border-b-2 px-3 py-2 text-xs font-semibold uppercase tracking-wider transition-all whitespace-nowrap ${
                activeTab === "employees"
                  ? "border-[var(--foreground)] text-[var(--foreground)]"
                  : "border-transparent text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
            >
              Team Members ({teamCount})
            </button>
            <button
              onClick={() => setActiveTab("qrcodes")}
              className={`border-b-2 px-3 py-2 text-xs font-semibold uppercase tracking-wider transition-all whitespace-nowrap flex items-center gap-1.5 ${
                activeTab === "qrcodes"
                  ? "border-[var(--foreground)] text-[var(--foreground)]"
                  : "border-transparent text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              }`}
            >
              <QrCode size={13} />
              <span>QR Codes & URLs ({1 + teamCount})</span>
            </button>
          </div>

          {/* Tab 0: Lifecycle Status Stepper (Locked for Free Plan & Expired, Unlocked for Active Free Trial & Pro) */}
          {activeTab === "status" && (
            <div className="space-y-4">
              {(current.subscriptionPlan === "free" || isExpired) ? (
                <div className="rounded-[5px] border border-[var(--border)] bg-[var(--card)] p-6 text-center space-y-4">
                  <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-[5px] bg-[var(--accent)] text-[var(--foreground)] border border-[var(--border)]">
                    <Lock size={18} />
                  </div>
                  <div className="space-y-1 max-w-md mx-auto">
                    <h4 className="font-headline text-base font-bold text-[var(--foreground)]">
                      Card Production & Lifecycle Locked
                    </h4>
                    <p className="text-xs text-[var(--muted-foreground)] leading-relaxed">
                      {isExpired
                        ? "This company's subscription has expired and reverted to the Free Plan. Physical NFC card manufacturing, dispatch pipeline, and milestone tracking are locked for expired accounts."
                        : "This company is currently on the Free Plan. Physical NFC card manufacturing, dispatch pipeline, and milestone tracking are locked for free tier accounts."}
                    </p>
                  </div>

                  {!isReadOnlySubscription && (
                    <div className="pt-1">
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        onClick={() => setActiveTab("subscription")}
                      >
                        {isExpired ? "Renew in Subscription & Validity" : "Upgrade to Pro or Free Trial"}
                      </Button>
                    </div>
                  )}

                  {/* Locked Pipeline Preview */}
                  <div className="pt-5 border-t border-[var(--border)] text-left space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[10px] uppercase font-semibold tracking-wider text-[var(--muted-foreground)]">
                        Workflow Pipeline (Locked Preview)
                      </span>
                      <span className="rounded-[4px] border border-[var(--border)] bg-[var(--accent)] px-2 py-0.5 font-mono text-[9px] uppercase font-semibold text-[var(--muted-foreground)] flex items-center gap-1">
                        <Lock size={10} />
                        <span>Requires Active Pro or Free Trial</span>
                      </span>
                    </div>

                    <div className="relative space-y-5 opacity-40 select-none pointer-events-none before:absolute before:left-[15px] before:top-4 before:bottom-4 before:w-[2px] before:bg-[var(--border)]">
                      {PRO_LIFECYCLE_STEPS.map((step, idx) => (
                        <div key={step.key} className="relative flex items-start gap-4">
                          <div className="relative z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)] font-mono text-xs font-semibold">
                            {idx + 1}
                          </div>
                          <div className="min-w-0 flex-1 pt-0.5">
                            <p className="text-xs font-semibold text-[var(--foreground)]">
                              {step.title}
                            </p>
                            <p className="text-xs text-[var(--muted-foreground)] mt-0.5">
                              {step.description}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="rounded-[5px] border border-[var(--border)] bg-[var(--card)] p-4 sm:p-5 space-y-5">
                  {/* Partner Responsibility Banner */}
                  {(current.referredByName || current.referredByCode) && (
                    <div className="rounded-[5px] border border-[var(--border)] bg-[var(--accent)]/40 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="space-y-0.5">
                        <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-[var(--foreground)] block">
                          Handled by Partner: {current.referredByName || current.referredByCode}
                        </span>
                        <span className="text-[11px] text-[var(--muted-foreground)] block">
                          Partner manages customer greetings, design hand-off &amp; follow-ups. Any updates here sync bi-directionally.
                        </span>
                      </div>
                      {current.referredByCode && (
                        <span className="rounded-[4px] border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--foreground)]">
                          {current.referredByCode}
                        </span>
                      )}
                    </div>
                  )}

                  <div>
                    <h4 className="font-headline text-xs font-bold uppercase tracking-wider text-[var(--foreground)]">
                      {current.subscriptionPlan === "pro"
                        ? "Pro Plan Card Production & Dispatch"
                        : "Free Trial Lifecycle & Card Production"}
                    </h4>
                    <p className="text-[11px] text-[var(--muted-foreground)] mt-0.5">
                      {current.subscriptionPlan === "pro"
                        ? "Track active Pro plan physical card manufacturing, courier dispatch, and customer delivery confirmation."
                        : "Track welcome WhatsApp greeting, card manufacturing, doorstep courier delivery, and scheduled 30/60/90-day follow-ups."}
                    </p>
                  </div>

                  {/* Vertical Checklist Stepper with generous breathing space */}
                  <div className="relative space-y-6 before:absolute before:left-[15px] before:top-4 before:bottom-4 before:w-[2px] before:bg-[var(--border)]">
                    {activeSteps.map((step) => {
                      const stepData = current.cardProcess?.[step.key];
                      const isCompleted = Boolean(stepData?.completed || (step.isAuto && stepData?.completed !== false));
                      const timestamp = stepData?.updated_at || (step.isAuto ? step.fallbackDate : null);
                      const formattedDate = formatStepTimestamp(timestamp);
                      const updatedByLabel = stepData?.updated_by_role
                        ? `by ${stepData.updated_by_role.charAt(0).toUpperCase() + stepData.updated_by_role.slice(1)}${stepData.updated_by_name ? ` (${stepData.updated_by_name})` : ""}`
                        : null;
                      const isToggling = togglingMilestoneKey === step.key;
                      const stepEditable = canToggleMilestone(step.key);

                      return (
                        <div key={step.key} className="relative flex items-start gap-4 group">
                          {/* Checkbox / Circle Node */}
                          <button
                            type="button"
                            onClick={() => {
                              if (!stepEditable || isToggling) return;
                              setConfirmStepModal({
                                stepKey: step.key,
                                title: step.title,
                                targetCompleted: !isCompleted,
                              });
                            }}
                            disabled={!stepEditable || isToggling}
                            className={`relative z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition-all ${
                              stepEditable ? "cursor-pointer" : "cursor-not-allowed opacity-70"
                            } ${
                              isCompleted
                                ? "border-[var(--foreground)] bg-[var(--foreground)] text-[var(--background)] shadow-xs"
                                : "border-[var(--border)] bg-[var(--background)] hover:border-[var(--foreground)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                            }`}
                            title={
                              !stepEditable
                                ? "Managed by Admin"
                                : isCompleted
                                ? "Click to revert"
                                : "Click to mark completed"
                            }
                          >
                            {/* Optimistic: the new state shows at once; it reverts only if the save fails. */}
                            {isCompleted ? (
                              <Check size={14} strokeWidth={2.6} />
                            ) : (
                              <div className="h-2 w-2 rounded-full bg-[var(--muted-foreground)]/40 group-hover:bg-[var(--foreground)] transition-colors" />
                            )}
                          </button>

                          {/* Text and Completion Date with ample breathing space */}
                          <div
                            className={`min-w-0 flex-1 pt-0.5 select-none ${stepEditable ? "cursor-pointer" : ""}`}
                            onClick={() => {
                              if (!stepEditable || isToggling) return;
                              setConfirmStepModal({
                                stepKey: step.key,
                                title: step.title,
                                targetCompleted: !isCompleted,
                              });
                            }}
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`text-xs sm:text-sm font-semibold tracking-tight transition-colors ${
                                  isCompleted
                                    ? "text-[var(--foreground)]"
                                    : "text-[var(--muted-foreground)] group-hover:text-[var(--foreground)]"
                                }`}
                              >
                                {step.title}
                              </span>
                              {isCompleted && (
                                <span className="rounded-[4px] px-1.5 py-0.5 text-[9px] font-mono font-medium border border-[var(--border)] bg-[var(--accent)] text-[var(--foreground)]">
                                  Done
                                </span>
                              )}
                            </div>

                            <p className="text-xs text-[var(--muted-foreground)] mt-0.5 leading-relaxed">
                              {step.description}
                            </p>

                            {/* Manual Greetings Action Bar */}
                            {step.key === "greetings_sent" && (
                              <div
                                className="mt-3 flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--border)]/50"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  onClick={() => handleSendGreeting()}
                                  className="inline-flex items-center gap-1.5 rounded-[5px] bg-[#25D366] hover:bg-[#20ba59] text-white px-3 py-1 text-xs font-semibold shadow-xs transition-colors cursor-pointer"
                                  title={`Open WhatsApp Web with ready-made greeting to ${cleanRecipientPhone || "customer"}`}
                                >
                                  <MessageCircle size={13} />
                                  <span>Send Greetings</span>
                                  <ExternalLink size={11} className="opacity-70" />
                                </button>

                                <button
                                  type="button"
                                  onClick={() => {
                                    setCustomGreetingText(defaultGreetingMessage);
                                    setShowGreetingModal(true);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-[5px] border border-[var(--border)] bg-[var(--accent)] hover:bg-[var(--border)] text-[var(--foreground)] px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer"
                                  title="Preview or edit template message before sending"
                                >
                                  <span>Preview / Edit Template</span>
                                </button>
                              </div>
                            )}

                            {isCompleted && (formattedDate || updatedByLabel) && (
                              <p className="font-mono text-[10px] text-[var(--muted-foreground)] mt-1 font-medium">
                                {formattedDate}
                                {updatedByLabel ? `${formattedDate ? " • " : ""}${updatedByLabel}` : ""}
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Schedule Custom Follow-up Reminder (Admin) */}
                  {!isReadOnlySubscription && (
                    <form
                      onSubmit={handleScheduleFollowup}
                      className="pt-4 border-t border-[var(--border)] space-y-2.5"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-[var(--muted-foreground)]">
                          Schedule Follow-Up Reminder
                        </span>
                        {current.nextFollowupAt && (
                          <span className="font-mono text-[10px] text-[var(--foreground)]">
                            Next: {formatDate(current.nextFollowupAt)}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="date"
                          value={followupDate}
                          onChange={(e) => setFollowupDate(e.target.value)}
                          className="rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-xs text-[var(--foreground)] outline-none focus:border-[var(--foreground)]"
                        />
                        <input
                          type="text"
                          value={followupNote}
                          onChange={(e) => setFollowupNote(e.target.value)}
                          placeholder="e.g. Call tomorrow for card confirmation & renewal..."
                          className="flex-1 rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-3 py-1.5 text-xs text-[var(--foreground)] outline-none focus:border-[var(--foreground)]"
                        />
                        <Button
                          type="submit"
                          variant="secondary"
                          size="sm"
                          isLoading={savingFollowup}
                          disabled={!followupNote.trim()}
                        >
                          Schedule
                        </Button>
                      </div>
                      {followupFeedback && (
                        <p className="text-[11px] text-[var(--muted-foreground)]">{followupFeedback}</p>
                      )}
                    </form>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Tab 1: Overview & Metadata */}
          {activeTab === "overview" && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="rounded-[5px] border border-[var(--border)] bg-[var(--accent)]/30 p-3">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted-foreground)] block">
                    Account Status
                  </span>
                  <div className="mt-1 flex items-center gap-1.5">
                    <span
                      className={`inline-block h-2 w-2 rounded-full ${
                        current.status === "active"
                          ? "bg-emerald-500"
                          : current.status === "suspended"
                          ? "bg-amber-500"
                          : "bg-rose-500"
                      }`}
                    />
                    <span className="font-mono text-xs font-bold uppercase text-[var(--foreground)]">
                      {current.status}
                    </span>
                  </div>
                </div>

                <div className="rounded-[5px] border border-[var(--border)] bg-[var(--accent)]/30 p-3">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted-foreground)] block">
                    Total Cards
                  </span>
                  <span className="font-headline text-base font-bold text-[var(--foreground)] mt-0.5 block">
                    {current.totalCardsIssued} Issued
                  </span>
                </div>

                <div className="rounded-[5px] border border-[var(--border)] bg-[var(--accent)]/30 p-3">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted-foreground)] block">
                    Primary Card
                  </span>
                  <span className="font-headline text-base font-bold text-[var(--foreground)] mt-0.5 block">
                    {current.primaryCardCount} Assigned
                  </span>
                </div>

                <div className="rounded-[5px] border border-[var(--border)] bg-[var(--accent)]/30 p-3">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted-foreground)] block">
                    Team Members
                  </span>
                  <span className="font-headline text-base font-bold text-[var(--foreground)] mt-0.5 block">
                    {teamCount} Profile{teamCount === 1 ? "" : "s"}
                  </span>
                </div>
              </div>

              {/* Profile completion: the same checklist the owner sees on Home */}
              {typeof current.profileCompletionPercentage === "number" && (
                <div className="rounded-[5px] border border-[var(--border)] bg-[var(--card)] p-4 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <h4 className="font-headline text-xs font-bold uppercase tracking-wider text-[var(--foreground)]">
                      Profile Completion
                    </h4>
                    <span
                      className={`font-mono text-sm font-bold tabular-nums ${
                        current.profileCompletionPercentage === 100
                          ? "text-emerald-600 dark:text-emerald-400"
                          : current.profileCompletionPercentage >= 60
                          ? "text-amber-600 dark:text-amber-400"
                          : "text-red-600 dark:text-red-400"
                      }`}
                    >
                      {current.profileCompletionPercentage}%
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-[var(--muted)]">
                    <div
                      className={`h-full rounded-full ${
                        current.profileCompletionPercentage === 100
                          ? "bg-emerald-500"
                          : current.profileCompletionPercentage >= 60
                          ? "bg-amber-500"
                          : "bg-red-500"
                      }`}
                      style={{ width: `${current.profileCompletionPercentage}%` }}
                    />
                  </div>
                  {(current.profileCompletionMissing ?? []).length > 0 ? (
                    <div className="text-xs">
                      <span className="text-[var(--muted-foreground)] block mb-1.5">Still missing</span>
                      <div className="flex flex-wrap gap-1.5">
                        {(current.profileCompletionMissing ?? []).map((m) => (
                          <span
                            key={m}
                            className="rounded-[4px] border border-[var(--border)] bg-[var(--accent)]/40 px-2 py-0.5 text-[11px] text-[var(--foreground)]"
                          >
                            {m}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-[var(--muted-foreground)]">Everything on the checklist is filled in.</p>
                  )}
                  {current.profileCompletionPercentage < 60 && (
                    <p className="text-[11px] text-[var(--muted-foreground)]">Below 60%: they can&apos;t apply for the free trial yet.</p>
                  )}
                </div>
              )}

              {/* Contact & Registration Information */}
              <div className="rounded-[5px] border border-[var(--border)] bg-[var(--card)] p-4 space-y-3">
                <h4 className="font-headline text-xs font-bold uppercase tracking-wider text-[var(--foreground)]">
                  Contact & Organization Info
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div>
                    <span className="text-[var(--muted-foreground)] block">Phone Number</span>
                    <span className="font-mono font-medium text-[var(--foreground)]">
                      {current.phoneNumber || current.phone || "—"}
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--muted-foreground)] block">Email Address</span>
                    <span className="font-mono font-medium text-[var(--foreground)]">
                      {current.email || "—"}
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--muted-foreground)] block">Member Since</span>
                    <span className="font-mono font-medium text-[var(--foreground)]">
                      {formatDate(current.createdAt)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--muted-foreground)] block">Current Validity</span>
                    <div className="flex items-center gap-2 mt-0.5">
                      <span
                        className={`font-mono font-bold ${
                          isExpired
                            ? "text-rose-500"
                            : validity.isEndingSoon
                            ? "text-amber-500"
                            : "text-[var(--foreground)]"
                        }`}
                      >
                        {current.subscriptionPlan === "free"
                          ? "N/A (Free Tier)"
                          : isExpired
                          ? "Subscription Expired"
                          : validity.label}
                      </span>
                      {!isReadOnlySubscription && (
                        <button
                          type="button"
                          onClick={() => setActiveTab("subscription")}
                          className="rounded-[4px] px-2 py-0.5 text-[10px] font-semibold text-[var(--foreground)] bg-[var(--accent)] hover:bg-[var(--foreground)] hover:text-[var(--background)] border border-[var(--border)] transition-colors cursor-pointer"
                        >
                          Change Plan
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Tab 2: Subscription & Validity Settings */}
          {activeTab === "subscription" && !isReadOnlySubscription && (
            <div className="space-y-4">
              <div className="rounded-[5px] border border-[var(--border)] bg-[var(--card)] p-4 space-y-4">
                <div>
                  <h4 className="font-headline text-xs font-bold uppercase tracking-wider text-[var(--foreground)]">
                    Subscription Plan & Validity Settings
                  </h4>
                  <p className="text-[11px] text-[var(--muted-foreground)] mt-0.5">
                    Select active tier (Free, Free Trial, or Pro Plan). Adjusting validity applies automatically to the business owner and synchronized team members.
                  </p>
                </div>

                {/* Plan Dropdown */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-[var(--foreground)]">
                    Subscription Plan Tier:
                  </label>
                  <select
                    value={editPlan}
                    onChange={(e) => handlePlanSelect(e.target.value as SubscriptionPlanType)}
                    className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs font-medium outline-none focus:border-[var(--foreground)]"
                  >
                    <option value="free">Free</option>
                    <option value="trial">Free Trial</option>
                    <option value="pro">Pro</option>
                  </select>
                </div>

                {/* Free Plan Info */}
                {editPlan === "free" ? (
                  <div className="rounded-[5px] border border-[var(--border)] bg-[var(--accent)]/40 p-3.5 flex items-center gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[5px] bg-[var(--accent)] font-mono font-bold text-xs border border-[var(--border)]">
                      FREE
                    </div>
                    <div>
                      <p className="font-semibold text-xs text-[var(--foreground)]">
                        Free Tier Active
                      </p>
                      <p className="text-[11px] text-[var(--muted-foreground)]">
                        Account has standard profile access. Card subscription validity is N/A until upgraded to Pro or granted a Free Trial.
                      </p>
                    </div>
                  </div>
                ) : (
                  /* Dates Form for Pro / Free Trial */
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    {/* Start Date */}
                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold text-[var(--foreground)] flex items-center gap-1.5">
                        <Calendar size={13} />
                        Subscription Start Date:
                      </label>
                      <input
                        type="date"
                        value={editStartDate}
                        onChange={(e) => handleStartDateChange(e.target.value)}
                        className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-3 py-1.5 text-xs font-medium outline-none focus:border-[var(--foreground)]"
                      />
                    </div>

                    {/* Expiry Date */}
                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold text-[var(--foreground)] flex items-center justify-between">
                        <span className="flex items-center gap-1.5">
                          <Clock size={13} />
                          Subscription Expiry Date:
                        </span>
                        {editPlan === "trial" && (
                          <span className="text-[10px] font-mono text-emerald-500 font-semibold">
                            (100 Days Standard)
                          </span>
                        )}
                      </label>
                      <input
                        type="date"
                        value={editExpiryDate}
                        onChange={(e) => setEditExpiryDate(e.target.value)}
                        className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-3 py-1.5 text-xs font-medium outline-none focus:border-[var(--foreground)]"
                      />
                    </div>
                  </div>
                )}

                {/* Action Controls */}
                <div className="flex items-center justify-end border-t border-[var(--border)] pt-4">
                  <Button
                    variant={savedSuccess ? "secondary" : "primary"}
                    size="sm"
                    onClick={handleSaveCompanyPlan}
                    isLoading={actionLoading}
                    className={savedSuccess ? "!border-emerald-500/50 !text-emerald-500 font-semibold" : ""}
                  >
                    {savedSuccess ? (
                      <span className="flex items-center gap-1.5">
                        <Check size={14} className="text-emerald-500" />
                        Saved!
                      </span>
                    ) : (
                      "Save All Changes"
                    )}
                  </Button>
                </div>
              </div>

              {company && <CompanyInvoices companyId={company.id} />}
            </div>
          )}

          {/* Tab 3: Team Members List */}
          {activeTab === "employees" && showEmployeeStatus && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => (backLabel && statusEmployeeId === initialEmployeeId ? onClose() : setStatusEmployeeId(null))}
                  className="inline-flex items-center gap-1.5 rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--accent)] transition-colors cursor-pointer"
                >
                  <ArrowLeft size={13} />
                  <span>{backLabel && statusEmployeeId === initialEmployeeId ? backLabel : "All team members"}</span>
                </button>
                {backLabel && statusEmployeeId === initialEmployeeId && (
                  <button
                    type="button"
                    onClick={() => setStatusEmployeeId(null)}
                    className="text-xs font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)] underline underline-offset-2 cursor-pointer"
                  >
                    See all team members
                  </button>
                )}
              </div>

              {!statusEmployee ? (
                <div className="flex items-center justify-center gap-2 rounded-[5px] border border-[var(--border)] bg-[var(--card)] py-10 text-xs text-[var(--muted-foreground)]">
                  <Loader2 size={14} className="animate-spin" />
                  <span>Loading team member...</span>
                </div>
              ) : (
                <div className="rounded-[5px] border border-[var(--border)] bg-[var(--card)] p-4 sm:p-5 space-y-5">
                  <div className="flex items-center gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[5px] bg-[var(--accent)] font-headline text-xs font-bold text-[var(--foreground)] border border-[var(--border)] overflow-hidden">
                      {statusEmployee.avatarUrl ? (
                        <img src={statusEmployee.avatarUrl} alt="" className="h-full w-full object-cover" />
                      ) : (
                        statusEmployee.name.charAt(0).toUpperCase()
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <h4 className="font-headline text-sm font-bold text-[var(--foreground)] truncate">
                        {statusEmployee.name}
                      </h4>
                      <p className="text-[11px] text-[var(--muted-foreground)] truncate">
                        {statusEmployee.designation || "Team Member"} • Team card status
                      </p>
                    </div>
                    <span className="shrink-0 rounded-[4px] border border-[var(--border)] bg-[var(--accent)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--foreground)]">
                      {statusEmployee.plan === "trial" ? "Free Trial" : statusEmployee.plan === "free" ? "Free Plan" : "Pro Card"}
                    </span>
                  </div>

                  {statusEmployee.boughtWithPrimary && (
                    <div className="rounded-[5px] border border-[var(--border)] bg-[var(--accent)]/40 px-3.5 py-2.5 text-[11px] text-[var(--muted-foreground)] leading-relaxed">
                      <span className="font-semibold text-[var(--foreground)]">Bought together with the primary card.</span>{" "}
                      Marking the company&apos;s status also marks this card. You can still change this card on its own here.
                    </div>
                  )}

                  {current.subscriptionPlan === "free" || isExpired || statusEmployee.plan === "free" ? (
                    <div className="flex items-start gap-2.5 rounded-[5px] border border-[var(--border)] bg-[var(--background)] p-3.5 text-xs text-[var(--muted-foreground)]">
                      <Lock size={14} className="mt-0.5 shrink-0" />
                      <span>
                        {statusEmployee.plan === "free"
                          ? "This team member is on the Free Plan, so there is no physical card to track. Set them to Pro or Free Trial in the team list first."
                          : "Card status is locked while the company is on the Free Plan or expired."}
                      </span>
                    </div>
                  ) : (
                    <div className="relative space-y-6 before:absolute before:left-[15px] before:top-4 before:bottom-4 before:w-[2px] before:bg-[var(--border)]">
                      {employeeStepsFor(statusEmployee).map((step) => {
                        const stepData = statusEmployee.cardProcess?.[step.key];
                        const isCompleted = employeeStepDone(statusEmployee, step);
                        const formattedDate = formatStepTimestamp(stepData?.updated_at || (step.isAuto ? step.fallbackDate : null));
                        const updatedByLabel = stepData?.updated_by_role
                          ? `by ${stepData.updated_by_role.charAt(0).toUpperCase() + stepData.updated_by_role.slice(1)}${stepData.updated_by_name ? ` (${stepData.updated_by_name})` : ""}`
                          : null;
                        const isToggling = togglingMilestoneKey === `${statusEmployee.id}:${step.key}`;
                        const stepEditable = canToggleMilestone(step.key);
                        const askConfirm = () => {
                          if (!stepEditable || isToggling) return;
                          setConfirmStepModal({
                            employeeId: statusEmployee.id,
                            stepKey: step.key,
                            title: step.title,
                            targetCompleted: !isCompleted,
                          });
                        };

                        return (
                          <div key={step.key} className="relative flex items-start gap-4 group">
                            <button
                              type="button"
                              onClick={askConfirm}
                              disabled={!stepEditable || isToggling}
                              className={`relative z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition-all ${
                                stepEditable ? "cursor-pointer" : "cursor-not-allowed opacity-70"
                              } ${
                                isCompleted
                                  ? "border-[var(--foreground)] bg-[var(--foreground)] text-[var(--background)] shadow-xs"
                                  : "border-[var(--border)] bg-[var(--background)] hover:border-[var(--foreground)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                              }`}
                              title={!stepEditable ? "Managed by Admin" : isCompleted ? "Click to revert" : "Click to mark completed"}
                            >
                              {isToggling ? (
                                <Loader2 size={13} className="animate-spin" />
                              ) : isCompleted ? (
                                <Check size={14} strokeWidth={2.6} />
                              ) : (
                                <div className="h-2 w-2 rounded-full bg-[var(--muted-foreground)]/40 group-hover:bg-[var(--foreground)] transition-colors" />
                              )}
                            </button>
                            <div
                              className={`min-w-0 flex-1 pt-0.5 select-none ${stepEditable ? "cursor-pointer" : ""}`}
                              onClick={askConfirm}
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={`text-xs sm:text-sm font-semibold tracking-tight transition-colors ${
                                    isCompleted
                                      ? "text-[var(--foreground)]"
                                      : "text-[var(--muted-foreground)] group-hover:text-[var(--foreground)]"
                                  }`}
                                >
                                  {step.title}
                                </span>
                                {isCompleted && (
                                  <span className="rounded-[4px] px-1.5 py-0.5 text-[9px] font-mono font-medium border border-[var(--border)] bg-[var(--accent)] text-[var(--foreground)]">
                                    Done
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-[var(--muted-foreground)] mt-0.5 leading-relaxed">
                                {step.description}
                              </p>
                              {isCompleted && (formattedDate || updatedByLabel) && (
                                <p className="font-mono text-[10px] text-[var(--muted-foreground)] mt-1 font-medium">
                                  {formattedDate}
                                  {updatedByLabel ? `${formattedDate ? " • " : ""}${updatedByLabel}` : ""}
                                </p>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {activeTab === "employees" && !showEmployeeStatus && (
            <div className="space-y-4">
              {/* Team Members & Cards Allocation Notice */}
              <div className="rounded-[5px] border border-[var(--border)] bg-[var(--accent)]/30 p-3.5 text-xs">
                <span className="font-semibold text-[var(--foreground)] block">
                  Team Members & Card Allocation
                </span>
                <p className="mt-1 text-[11px] text-[var(--muted-foreground)] leading-relaxed">
                  Assign individual card plans for team members. If a manual order was placed without purchasing extra team cards, set members to <span className="font-semibold text-[var(--foreground)]">Free Plan</span>. Set to <span className="font-semibold text-emerald-400">Pro Plan</span> for members with active card slots.
                </p>
              </div>

              {/* Employee Search Bar */}
              {teamCount > 3 && (
                <div className="relative">
                  <Search
                    size={15}
                    className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--muted-foreground)]"
                  />
                  <input
                    type="text"
                    placeholder="Search team member by name, designation, or email..."
                    value={empSearch}
                    onChange={(e) => setEmpSearch(e.target.value)}
                    className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--background)] pl-10 pr-4 py-2 text-xs outline-none focus:border-[var(--foreground)]"
                  />
                </div>
              )}

              {/* Employees List */}
              {teamCount > 0 ? (
                <div className="space-y-2 max-h-[360px] overflow-y-auto pr-1">
                  {(() => {
                    const filtered = (current.employees || []).filter((e) => {
                      if (!empSearch.trim()) return true;
                      const q = empSearch.toLowerCase();
                      return (
                        e.name.toLowerCase().includes(q) ||
                        (e.designation && e.designation.toLowerCase().includes(q)) ||
                        (e.email && e.email.toLowerCase().includes(q))
                      );
                    });

                    if (filtered.length === 0) {
                      return (
                        <div className="p-6 text-center text-xs text-[var(--muted-foreground)]">
                          No team members matched &quot;{empSearch}&quot;
                        </div>
                      );
                    }

                    return filtered.map((emp) => {
                      return (
                        <div
                          key={emp.id}
                          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 rounded-[5px] border border-[var(--border)] bg-[var(--card)] hover:border-[var(--foreground)]/40 transition-colors"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[5px] bg-[var(--accent)] font-headline text-xs font-bold text-[var(--foreground)] border border-[var(--border)]">
                              {emp.avatarUrl ? (
                                <img
                                  src={emp.avatarUrl}
                                  alt=""
                                  className="h-full w-full rounded-[5px] object-cover"
                                />
                              ) : (
                                emp.name.charAt(0).toUpperCase()
                              )}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="font-semibold text-xs text-[var(--foreground)] truncate">
                                  {emp.name}
                                </span>
                                {emp.slug && (
                                  <a
                                    href={buildPublicCardUrl(current.username || current.slug || current.id, emp.slug)}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                                    title="Open team member card"
                                  >
                                    <ExternalLink size={10} />
                                  </a>
                                )}
                              </div>
                              <p className="text-[11px] text-[var(--muted-foreground)] truncate">
                                {emp.designation || "Team Member"} {emp.email ? `• ${emp.email}` : ""}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center justify-between sm:justify-end gap-3 pt-2 sm:pt-0 border-t sm:border-t-0 border-[var(--border)] shrink-0">
                            {isReadOnlySubscription ? (
                              <span className="px-2 py-0.5 rounded-[4px] border border-[var(--border)] bg-[var(--accent)] font-mono text-[10px] font-semibold text-[var(--foreground)]">
                                {emp.plan === "trial"
                                  ? "Free Trial"
                                  : emp.isPremium && current.subscriptionPlan !== "free"
                                  ? "Pro Card"
                                  : "Free Plan"}
                              </span>
                            ) : (
                              <div className="flex items-center gap-2">
                                <select
                                  value={
                                    emp.plan ||
                                    (emp.isPremium
                                      ? (current.subscriptionPlan === "trial" ? "trial" : "pro")
                                      : "free")
                                  }
                                  onChange={(e) =>
                                    handleEmployeePlanChange(emp.id, e.target.value as "pro" | "trial" | "free")
                                  }
                                  disabled={updatingEmpId === emp.id}
                                  className={`rounded-[5px] border px-2.5 py-1 text-xs font-semibold outline-none cursor-pointer transition-all ${
                                    (emp.plan || (emp.isPremium ? (current.subscriptionPlan === "trial" ? "trial" : "pro") : "free")) !== "free"
                                      ? "border-[var(--border)] bg-[var(--accent)] text-[var(--foreground)] font-semibold"
                                      : "border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] focus:border-[var(--foreground)]"
                                  }`}
                                >
                                  <option value="pro" className="bg-[#18181b] text-gray-100 font-medium">Pro Plan (Team Card)</option>
                                  <option value="trial" className="bg-[#18181b] text-gray-100 font-medium">Free Trial (100-Day)</option>
                                  <option value="free" className="bg-[#18181b] text-gray-300 font-medium">Free Plan (No Card)</option>
                                </select>
                                {updatingEmpId === emp.id && (
                                  <Loader2 size={13} className="animate-spin text-[var(--muted-foreground)]" />
                                )}
                              </div>
                            )}

                            <span className="font-mono text-[11px] text-[var(--muted-foreground)] min-w-[70px] text-right">
                              {!emp.isPremium || current.subscriptionPlan === "free"
                                ? "N/A"
                                : validity.label}
                            </span>
                            <button
                              type="button"
                              onClick={() => setStatusEmployeeId(emp.id)}
                              className="inline-flex items-center gap-1.5 rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-2.5 py-1 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--accent)] transition-colors cursor-pointer"
                              title="Open this team member's card status"
                            >
                              <span>Card status</span>
                              {emp.plan !== "free" && (
                                <span className="font-mono text-[10px] text-[var(--muted-foreground)]">
                                  {employeeStepsFor(emp).filter((st) => employeeStepDone(emp, st)).length}/
                                  {employeeStepsFor(emp).length}
                                </span>
                              )}
                              <ChevronRight size={12} className="text-[var(--muted-foreground)]" />
                            </button>
                          </div>
                        </div>
                      );
                    });
                  })()}
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center rounded-[5px] border border-dashed border-[var(--border)] bg-[var(--card)] py-10 text-center">
                  <Users size={32} className="text-[var(--muted-foreground)] opacity-40 mb-2" />
                  <p className="text-xs font-semibold text-[var(--foreground)]">
                    No Team Members
                  </p>
                  <p className="text-[11px] text-[var(--muted-foreground)] mt-0.5">
                    This company has not added any employee profiles yet.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Tab 4: QR Codes & Public URLs */}
          {activeTab === "qrcodes" && (
            <div className="space-y-4">
              {/* Optional Search bar if there are multiple team members */}
              {teamCount > 2 && (
                <div className="relative">
                  <Search
                    size={14}
                    className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--muted-foreground)]"
                  />
                  <input
                    type="text"
                    placeholder="Search QR code by team member name, designation, or email..."
                    value={qrSearch}
                    onChange={(e) => setQrSearch(e.target.value)}
                    className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--background)] pl-10 pr-4 py-2 text-xs outline-none focus:border-[var(--foreground)]"
                  />
                </div>
              )}

              {/* QR Code List */}
              <div className="space-y-3 max-h-[440px] overflow-y-auto pr-1">
                {/* 1. Primary Company / Owner Card */}
                {(() => {
                  const ownerMatches =
                    !qrSearch.trim() ||
                    current.businessName.toLowerCase().includes(qrSearch.toLowerCase()) ||
                    current.ownerName.toLowerCase().includes(qrSearch.toLowerCase()) ||
                    (current.username && current.username.toLowerCase().includes(qrSearch.toLowerCase()));

                  if (!ownerMatches) return null;

                  const ownerSlug = current.username || current.slug || current.id;
                  const ownerUrl = buildPublicCardUrl(ownerSlug);
                  const ownerFileName = `qr-${(current.username || current.businessName).toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

                  return (
                    <div className="space-y-1">
                      <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted-foreground)] block font-semibold px-0.5">
                        Primary Card
                      </span>
                      <CompanyQrCardRow
                        isPrimary
                        title={current.businessName}
                        subtitle={`Owner: ${current.ownerName}${current.email ? ` • ${current.email}` : ""}`}
                        url={ownerUrl}
                        badge="Primary"
                        downloadFileName={ownerFileName}
                      />
                    </div>
                  );
                })()}

                {/* 2. Team Member Cards */}
                {teamCount > 0 ? (
                  (() => {
                    const filteredTeam = (current.employees || []).filter((emp) => {
                      if (!qrSearch.trim()) return true;
                      const q = qrSearch.toLowerCase();
                      return (
                        emp.name.toLowerCase().includes(q) ||
                        (emp.designation && emp.designation.toLowerCase().includes(q)) ||
                        (emp.email && emp.email.toLowerCase().includes(q))
                      );
                    });

                    if (filteredTeam.length === 0 && qrSearch.trim()) {
                      return (
                        <div className="p-6 text-center text-xs text-[var(--muted-foreground)] rounded-[5px] border border-dashed border-[var(--border)]">
                          No team members matched &quot;{qrSearch}&quot;
                        </div>
                      );
                    }

                    return (
                      <div className="space-y-1 pt-1">
                        <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted-foreground)] block font-semibold px-0.5">
                          Team Cards ({filteredTeam.length})
                        </span>
                        <div className="space-y-1.5">
                          {filteredTeam.map((emp) => {
                            const ownerSlug = current.username || current.slug || current.id;
                            const empSlug = emp.slug || emp.id;
                            const empUrl = buildPublicCardUrl(ownerSlug, empSlug);
                            const dlName = `qr-${ownerSlug}-${empSlug}`.toLowerCase().replace(/[^a-z0-9]+/g, "-");

                            return (
                              <CompanyQrCardRow
                                key={emp.id}
                                title={emp.name}
                                subtitle={`${emp.designation || "Team Member"}${emp.email ? ` • ${emp.email}` : ""}`}
                                url={empUrl}
                                badge={
                                  emp.isPremium && current.subscriptionPlan !== "free"
                                    ? "Team Pro"
                                    : "Team Member"
                                }
                                downloadFileName={dlName}
                              />
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()
                ) : (
                  <div className="rounded-[5px] border border-dashed border-[var(--border)] p-4 text-center">
                    <p className="text-xs text-[var(--muted-foreground)]">
                      No team member cards yet. You can add employees in the <strong>Team Members</strong> tab.
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </Modal>

      {/* Milestone Step Confirmation Modal */}
      {confirmStepModal && (
        <Modal
          isOpen={Boolean(confirmStepModal)}
          onClose={() => !togglingMilestoneKey && setConfirmStepModal(null)}
          maxWidth="sm"
        >
          <div className="space-y-4">
            <div className="space-y-1.5">
              <h4 className="font-headline text-base font-bold text-[var(--foreground)]">
                {confirmStepModal.targetCompleted ? "Confirm Milestone" : "Revert Milestone"}
              </h4>
              <p className="text-xs text-[var(--muted-foreground)] leading-relaxed">
                {confirmStepModal.employeeId
                  ? confirmStepModal.targetCompleted
                    ? `Mark "${confirmStepModal.title}" as completed for this team member? It will be stamped with the current date & time.`
                    : `Revert "${confirmStepModal.title}" to incomplete for this team member?`
                  : confirmStepModal.targetCompleted
                  ? `Are you sure you want to mark "${confirmStepModal.title}" as completed? This will stamp the milestone with the current date & time and automatically synchronize physical card fulfillment.${
                      (current.employees || []).some((e) => e.boughtWithPrimary)
                        ? " Team cards bought together with this card are marked too."
                        : ""
                    }`
                  : `Are you sure you want to revert "${confirmStepModal.title}" to incomplete?${
                      (current.employees || []).some((e) => e.boughtWithPrimary)
                        ? " Team cards bought together with this card are reverted too."
                        : ""
                    }`}
              </p>
              {(() => {
                const emp = confirmStepModal.employeeId
                  ? (current.employees || []).find((e) => e.id === confirmStepModal.employeeId)
                  : null;
                const keys = cascadedMilestoneKeys(
                  emp ? emp.cardProcess : current.cardProcess,
                  confirmStepModal.stepKey,
                  confirmStepModal.targetCompleted,
                  emp ? emp.plan : current.subscriptionPlan
                );
                if (keys.length === 0) return null;
                const titleOf = (k: string) => TRIAL_LIFECYCLE_STEPS.find((s) => s.key === k)?.title || k;
                return (
                  <p className="text-xs text-[var(--muted-foreground)] leading-relaxed">
                    {confirmStepModal.targetCompleted ? "Earlier steps also marked: " : "Later steps also cleared: "}
                    <span className="text-[var(--foreground)]">{keys.map(titleOf).join(", ")}</span>
                  </p>
                );
              })()}
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-[var(--border)]">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setConfirmStepModal(null)}
                disabled={Boolean(togglingMilestoneKey)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                isLoading={
                  togglingMilestoneKey ===
                  (confirmStepModal.employeeId
                    ? `${confirmStepModal.employeeId}:${confirmStepModal.stepKey}`
                    : confirmStepModal.stepKey)
                }
                onClick={async () => {
                  const { stepKey: targetKey, targetCompleted, employeeId } = confirmStepModal;
                  setConfirmStepModal(null);
                  if (employeeId) {
                    await handleToggleEmployeeStep(employeeId, targetKey, targetCompleted);
                  } else {
                    await handleToggleMilestoneStep(targetKey, targetCompleted);
                  }
                }}
              >
                {confirmStepModal.targetCompleted ? "Yes, Mark Completed" : "Yes, Revert"}
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {/* Greetings Preview & Customization Modal */}
      {showGreetingModal && (
        <Modal
          isOpen={showGreetingModal}
          onClose={() => setShowGreetingModal(false)}
          maxWidth="lg"
        >
          <div className="space-y-4">
            <div className="flex items-start justify-between border-b border-[var(--border)] pb-3">
              <div>
                <h3 className="font-headline text-base font-bold text-[var(--foreground)]">
                  Send Welcome Greeting
                </h3>
                <p className="text-xs text-[var(--muted-foreground)] mt-0.5">
                  Recipient: <span className="font-semibold text-[var(--foreground)]">{recipientName}</span> ({cleanRecipientPhone ? `+${cleanRecipientPhone}` : "No phone number available"})
                </p>
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-[var(--muted-foreground)]">
                  Opens in your currently logged-in WhatsApp Web / WhatsApp App session.
                </span>

                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(effectiveGreeting);
                    setCopiedGreeting(true);
                    setTimeout(() => setCopiedGreeting(false), 2000);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-[5px] border border-[var(--border)] bg-[var(--accent)] px-2.5 py-1 text-xs font-medium hover:bg-[var(--border)] text-[var(--foreground)] cursor-pointer transition-colors"
                >
                  {copiedGreeting ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
                  <span>{copiedGreeting ? "Copied!" : "Copy Template"}</span>
                </button>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[10px] font-mono uppercase tracking-wider text-[var(--muted-foreground)]">
                    Message Template (Dynamic & Editable)
                  </label>
                  {customGreetingText && customGreetingText !== defaultGreetingMessage && (
                    <button
                      type="button"
                      onClick={() => setCustomGreetingText(defaultGreetingMessage)}
                      className="text-[10px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] underline cursor-pointer"
                    >
                      Reset to default
                    </button>
                  )}
                </div>
                <textarea
                  rows={10}
                  value={effectiveGreeting}
                  onChange={(e) => setCustomGreetingText(e.target.value)}
                  className="w-full rounded-[5px] border border-[var(--border)] bg-[var(--background)] p-3 font-sans text-xs leading-relaxed text-[var(--foreground)] outline-none focus:border-[var(--primary)] resize-y"
                  placeholder="Type welcome message..."
                />
              </div>

              <div className="flex items-center gap-2 pt-1">
                <input
                  type="checkbox"
                  id="auto_mark_chk"
                  checked={autoMarkGreetingOnSend}
                  onChange={(e) => setAutoMarkGreetingOnSend(e.target.checked)}
                  className="rounded border-[var(--border)] accent-[var(--foreground)] cursor-pointer"
                />
                <label htmlFor="auto_mark_chk" className="text-xs text-[var(--muted-foreground)] cursor-pointer select-none">
                  Mark milestone "Greetings message sent" as completed upon sending
                </label>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border)] pt-3">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowGreetingModal(false)}
              >
                Close
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => handleSendGreetingViaWaMe()}
                disabled={!cleanRecipientPhone}
              >
                <span>WhatsApp App (wa.me)</span>
              </Button>
              <button
                type="button"
                onClick={() => handleSendGreeting()}
                disabled={!cleanRecipientPhone}
                className="inline-flex items-center gap-1.5 rounded-[5px] bg-[#25D366] hover:bg-[#20ba59] text-white px-3.5 py-1.5 text-xs font-semibold shadow-xs transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <MessageCircle size={14} />
                <span>Open in WhatsApp Web</span>
                <ExternalLink size={12} className="opacity-80" />
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
};
