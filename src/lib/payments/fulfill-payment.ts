import { createAdminClient } from "@/supabase/admin";
import { getRazorpayClient } from "@/lib/razorpay";
import { revalidatePath } from "next/cache";
import { createFulfillmentJobForOrder, createStaffNotification } from "@/lib/fulfillment/service";
import { getCouponRewardAmount, parseDiscountFromCouponCode } from "@/lib/coupons/tiers";
import { ORDER_TYPES, type OrderType } from "@/lib/billing/gst";
import { ensureInvoice } from "@/lib/invoices/service";
import { emailInvoiceForOrder } from "@/lib/invoices/email";
import { sendPushToAdmins } from "@/lib/push/send";
import { waitUntil } from "@vercel/functions";

/**
 * Applies a successful Razorpay payment to the customer's account.
 * SERVER ONLY. Used by both the checkout "verify" call and the Razorpay
 * webhook, so a customer who closes the page mid-payment still gets
 * upgraded.
 *
 * Safety rules:
 * - What was bought (plan, quantity, amount, whose account) comes from
 *   Razorpay's own record of the order (created by /create-order), never
 *   from the browser.
 * - Each payment is applied once: the order row is keyed by the Razorpay
 *   payment id, and a repeat call returns "already applied".
 * - Profile and team updates use the service-role client, because
 *   customers can no longer change plan fields themselves.
 */

export interface FulfillInput {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  /** When called from checkout: the signed-in customer. Must match the order. */
  expectedUserId?: string;
  /** Customer-chosen extras (not price-related). */
  designUrl?: string | null;
  designMode?: string | null;
  shippingAddress?: Record<string, unknown> | null;
  idempotencyKey?: string | null;
}

export type FulfillResult =
  | { ok: true; orderId: string; alreadyApplied: boolean; orderType: OrderType }
  | { ok: false; status: number; error: string };

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

export async function fulfillPayment(input: FulfillInput): Promise<FulfillResult> {
  const razorpay = getRazorpayClient();
  if (!razorpay) {
    return { ok: false, status: 500, error: "Payments are not configured on the server." };
  }
  let admin;
  try {
    admin = createAdminClient();
  } catch {
    return { ok: false, status: 500, error: "SUPABASE_SERVICE_ROLE_KEY is not set on the server." };
  }

  // 1. Already applied? (same payment sent twice, or verify + webhook)
  const { data: existing } = await admin
    .from("orders")
    .select("id, order_type")
    .eq("razorpay_payment_id", input.razorpayPaymentId)
    .maybeSingle();
  if (existing) {
    await ensureInvoice(admin, existing.id);
    waitUntil(emailInvoiceForOrder(admin, existing.id));
    return { ok: true, orderId: existing.id, alreadyApplied: true, orderType: existing.order_type };
  }

  // 2. What was actually bought, from Razorpay.
  let rzpOrder: {
    amount: number | string;
    amount_paid?: number | string;
    status?: string;
    notes?: Record<string, string | number | null> | null;
  };
  try {
    rzpOrder = (await razorpay.orders.fetch(input.razorpayOrderId)) as typeof rzpOrder;
  } catch (e) {
    console.error("[payments] could not fetch Razorpay order", e);
    return { ok: false, status: 502, error: "Could not confirm the payment with Razorpay. Please try again." };
  }

  const notes = rzpOrder.notes ?? {};
  const userId = String(notes.userId ?? "");
  const orderType = String(notes.orderType ?? "") as OrderType;
  if (!userId || !ORDER_TYPES.includes(orderType)) {
    return { ok: false, status: 400, error: "This payment is not linked to a Namma Info order." };
  }
  if (input.expectedUserId && input.expectedUserId !== userId) {
    return { ok: false, status: 403, error: "This payment belongs to a different account." };
  }

  const totalAmount = Number(notes.totalAmount ?? Number(rzpOrder.amount) / 100);
  const cardQuantity = Math.max(1, Number(notes.cardQuantity ?? 1));
  const unitPrice = Number(notes.unitPrice ?? totalAmount / cardQuantity);

  // Delivery address, artwork and chosen team members, saved when checkout opened.
  // The webhook has no browser to send them. Missing only for older checkouts.
  const { data: checkout, error: checkoutErr } = await admin
    .from("payment_checkouts")
    .select("shipping_address, design_url, design_mode, team_items")
    .eq("razorpay_order_id", input.razorpayOrderId)
    .maybeSingle();
  if (checkoutErr) console.error("[payments] could not load the checkout:", checkoutErr.message);
  const shippingAddress = checkout?.shipping_address ?? input.shippingAddress ?? {};
  const designUrl = checkout?.design_url ?? input.designUrl ?? null;
  const designMode = checkout?.design_mode ?? input.designMode;

  // 3. Record the order (once). The unique payment id stops double-applying
  //    if two calls race each other.
  const { data: order, error: orderErr } = await admin
    .from("orders")
    .insert({
      profile_id: userId,
      order_type: orderType,
      card_quantity: cardQuantity,
      unit_price: unitPrice,
      total_amount: totalAmount,
      status: "under_review",
      design_url: designUrl,
      design_mode: designMode === "uploaded" ? "uploaded" : "team_assist",
      shipping_address: shippingAddress,
      razorpay_order_id: input.razorpayOrderId,
      razorpay_payment_id: input.razorpayPaymentId,
      idempotency_key: input.idempotencyKey || null,
    })
    .select("id")
    .single();

  if (orderErr || !order) {
    // Lost a race with the other call: it has applied the payment.
    const { data: again } = await admin
      .from("orders")
      .select("id")
      .eq("razorpay_payment_id", input.razorpayPaymentId)
      .maybeSingle();
    if (again) return { ok: true, orderId: again.id, alreadyApplied: true, orderType };
    console.error("[payments] order insert failed", orderErr);
    return { ok: false, status: 500, error: "Payment received, but saving the order failed. Our team will fix it." };
  }

  // 4. Apply the plan change.
  const now = new Date();
  const { data: profile } = await admin
    .from("profiles")
    .select("subscription_plan, membership_expires_at, purchased_id_count, primary_card_count, slug, username")
    .eq("id", userId)
    .single();

  // Unused free trial days are never lost: the paid year starts when the trial would have ended.
  const wasTrial = profile?.subscription_plan === "trial";
  const currentExpiry = profile?.membership_expires_at ? new Date(profile.membership_expires_at).getTime() : 0;

  if (orderType === "pro_initial") {
    const yearStart = wasTrial ? Math.max(now.getTime(), currentExpiry) : now.getTime();
    const expires = new Date(yearStart + YEAR_MS).toISOString();
    const [{ count: empCount }, { count: branchCount }, { data: addonOrders }] = await Promise.all([
      admin.from("employees").select("id", { count: "exact", head: true }).eq("owner_id", userId),
      admin.from("branches").select("id", { count: "exact", head: true }).eq("owner_id", userId),
      admin.from("orders").select("card_quantity").eq("profile_id", userId).eq("order_type", "team_addon"),
    ]);
    const usedTeamSlots = (empCount || 0) + (branchCount || 0);
    const paidTeamSlots = (addonOrders || []).reduce((sum, r: any) => sum + Number(r.card_quantity || 0), 0);

    const upgrade: Record<string, unknown> = {
      subscription_plan: "pro",
      primary_card_count: Math.max(1, cardQuantity),
      purchased_id_count: Math.max(usedTeamSlots, paidTeamSlots),
      subscription_started_at: now.toISOString(),
      membership_expires_at: expires,
      is_member: true,
      status: "active",
    };
    const { error } = await admin.from("profiles").update(upgrade).eq("id", userId);
    if (error?.message?.includes("primary_card_count")) {
      // Database migration not run yet: upgrade without that column.
      delete upgrade.primary_card_count;
      await admin.from("profiles").update(upgrade).eq("id", userId);
    }
    await admin
      .from("employees")
      .update({ is_premium: true, subscription_expires_at: expires, subscription_started_at: now.toISOString() })
      .eq("owner_id", userId);
  } else if (orderType === "renewal") {
    const expires = new Date(Math.max(now.getTime(), currentExpiry) + YEAR_MS).toISOString();
    // First payment after a free trial: the paid plan starts today.
    const started = wasTrial ? { subscription_started_at: now.toISOString() } : {};
    await admin
      .from("profiles")
      .update({ membership_expires_at: expires, is_member: true, subscription_plan: "pro", status: "active", ...started })
      .eq("id", userId);
    await admin
      .from("employees")
      .update({ is_premium: true, subscription_expires_at: expires, ...started })
      .eq("owner_id", userId);
  } else if (orderType === "team_addon") {
    await admin
      .from("profiles")
      .update({ purchased_id_count: Number(profile?.purchased_id_count ?? 0) + cardQuantity })
      .eq("id", userId);
  } else if (orderType === "primary_card_addon") {
    const currentPrimary = Number(profile?.primary_card_count ?? 1);
    await admin
      .from("profiles")
      .update({ primary_card_count: currentPrimary + cardQuantity })
      .eq("id", userId);
  }

  await ensureInvoice(admin, order.id);
  // In the background, so the customer is not kept waiting for the email.
  waitUntil(emailInvoiceForOrder(admin, order.id));

  // 5. Handle Campaign Referral conversion & rewards
  try {
    const couponCodeFromOrder = typeof notes.couponCode === "string" ? notes.couponCode.trim().toUpperCase() : null;

    if (orderType === "pro_initial") {
      const { data: existingRef } = await admin
        .from("referrals")
        .select("id, amount_converted, coupon_code")
        .eq("referred_user_id", userId)
        .maybeSingle();

      // The reward depends on the discount the customer actually got on this order, which
      // create-order records in the Razorpay notes. A coupon stored on the referral row or
      // profile that was not applied at checkout must not lower (or raise) the reward.
      const rawDiscountNote = notes.discountAmount;
      const hasDiscountNote = rawDiscountNote !== undefined && rawDiscountNote !== null && rawDiscountNote !== "";
      const discountGiven = Math.max(0, Number(rawDiscountNote) || 0);
      const effectiveCouponCode = hasDiscountNote
        ? discountGiven > 0
          ? couponCodeFromOrder || null
          : null
        : couponCodeFromOrder || existingRef?.coupon_code || null; // orders created before discountAmount was recorded
      let matchedCoupon: { id: string; campaign_manager_id: string; code: string; discount_amount?: number; reward_amount?: number } | null = null;
      if (effectiveCouponCode) {
        const { data: cpn } = await admin
          .from("campaign_coupons")
          .select("id, campaign_manager_id, code, discount_amount, reward_amount")
          .eq("code", effectiveCouponCode)
          .maybeSingle();
        if (cpn) matchedCoupon = cpn as any;
      }

      const couponReward = hasDiscountNote
        ? getCouponRewardAmount(discountGiven)
        : matchedCoupon
        ? Number(matchedCoupon.reward_amount) ||
          getCouponRewardAmount(Number(matchedCoupon.discount_amount) || parseDiscountFromCouponCode(matchedCoupon.code) || 500)
        : effectiveCouponCode
        ? getCouponRewardAmount(parseDiscountFromCouponCode(effectiveCouponCode) || 500)
        : 1000;

      if (existingRef) {
        // Partner reward pool is ₹1,000 minus customer coupon discount (₹800 for ₹200 off, ₹700 for ₹300 off, ₹500 for ₹500 off, ₹1,000 with no coupon)
        const earnedCommission = couponReward;
        await admin
          .from("referrals")
          .update({
            status: "converted",
            amount_pending: 0,
            amount_converted: Math.max(earnedCommission, Number(existingRef.amount_converted) || earnedCommission),
            coupon_code: effectiveCouponCode || existingRef.coupon_code || null,
            converted_at: now.toISOString(),
            updated_at: now.toISOString(),
          })
          .eq("id", existingRef.id);
      } else if (effectiveCouponCode && matchedCoupon && matchedCoupon.campaign_manager_id !== userId) {
        await admin.from("referrals").insert({
          campaign_manager_id: matchedCoupon.campaign_manager_id,
          referred_user_id: userId,
          coupon_code: matchedCoupon.code,
          source: "coupon",
          status: "converted",
          amount_pending: 0,
          amount_converted: couponReward,
          converted_at: now.toISOString(),
        });
        await admin
          .from("profiles")
          .update({
            referred_by: matchedCoupon.campaign_manager_id,
            referred_by_code: matchedCoupon.code,
          })
          .eq("id", userId);
      }
    } else if (orderType === "renewal") {
      const { data: refRow } = await admin
        .from("referrals")
        .select("id, amount_converted, renewal_count")
        .eq("referred_user_id", userId)
        .maybeSingle();

      if (refRow) {
        const curConverted = Number(refRow.amount_converted) || 0;
        const curCount = Number(refRow.renewal_count) || 0;
        await admin
          .from("referrals")
          .update({
            amount_converted: curConverted + 500,
            renewal_count: curCount + 1,
            updated_at: now.toISOString(),
          })
          .eq("id", refRow.id);
      }
    }
  } catch (refRewardErr) {
    console.error("[Fulfill Payment] Referral reward error:", refRewardErr);
  }

  try {
    const { data: paidProfile } = await admin
      .from("profiles")
      .select("business_name, owner_name")
      .eq("id", userId)
      .maybeSingle();
    const bizName = paidProfile?.business_name || paidProfile?.owner_name || "Customer";

    if (orderType === "pro_initial" || orderType === "team_addon" || orderType === "primary_card_addon" || orderType === "team_card_addon") {
      await createFulfillmentJobForOrder(admin, {
        profileId: userId,
        orderId: order.id,
        orderType,
        cardQuantity,
        designUrl,
        designMode,
        shippingAddress,
        teamItems: checkout?.team_items ?? [],
      });
    }

    const orderLabel =
      orderType === "pro_initial"
        ? "New Pro Upgrade"
        : orderType === "team_addon"
        ? `Team Card Slots (+${cardQuantity})`
        : orderType === "primary_card_addon"
        ? `Extra Primary Card (+${cardQuantity})`
        : orderType === "team_card_addon"
        ? `Extra Team Member Cards (+${cardQuantity})`
        : "Annual Subscription Renewal";

    const title = `${orderLabel}: ${bizName}`;
    const message = `${bizName} completed ₹${totalAmount.toLocaleString("en-IN")} payment (${cardQuantity} card${cardQuantity === 1 ? "" : "s"}).`;
    // After the response, so a slow push service never delays the customer.
    waitUntil(sendPushToAdmins(admin, { title, body: message, url: "/admin", tag: `order-${order.id}` }));

    await createStaffNotification(admin, {
      recipientRole: "admin",
      eventType: `payment_${orderType}`,
      severity: orderType === "renewal" ? "info" : "action_required",
      title,
      message,
      entityType: "order",
      entityId: order.id,
      profileId: userId,
      dedupeKey: `payment_${input.razorpayPaymentId}`,
    });
  } catch (notifyErr) {
    console.warn("[Fulfill Payment] Fulfillment/Notification hook warning:", notifyErr);
  }

  try {
    if (profile?.slug) revalidatePath(`/${profile.slug}`);
    if (profile?.username) revalidatePath(`/${profile.username}`);
    revalidatePath("/dashboard/home");
    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard/team");
  } catch (revalErr) {
    console.warn("[Fulfill Payment] Failed to revalidate cache paths:", revalErr);
  }

  return { ok: true, orderId: order.id, alreadyApplied: false, orderType };
}
