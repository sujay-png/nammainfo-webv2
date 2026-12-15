import { NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { getRazorpayClient } from "@/lib/razorpay";
import { countBranches } from "@/features/branches/lib/card-count";
import {
  calculateInitialProCost,
  calculatePrimaryCardAddonCost,
  calculateTeamAddonCost,
  calculateRenewalCost,
} from "@/lib/pricing";
import { parseDiscountFromCouponCode } from "@/lib/coupons/tiers";
import { createAdminClient } from "@/supabase/admin";
import {
  billingState,
  buildQuote,
  orderLines,
  validateBillingDetails,
  type BillingDetails,
  type OrderType,
  type QuoteLine,
} from "@/lib/billing/gst";
import { buildInvoiceBuyer } from "@/lib/invoices/service";

const wholeQuantity = (value: unknown) => Math.max(1, Math.floor(Number(value)) || 1);
const MAX_COPIES_PER_MEMBER = 20;

/** Extra cards chosen per team member: [{ employeeId, quantity }]. Null when anything is off. */
function parseTeamItems(value: unknown): Map<string, number> | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const items = new Map<string, number>();
  for (const item of value) {
    const id = item?.employeeId;
    const quantity = item?.quantity;
    if (typeof id !== "string" || items.has(id)) return null;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_COPIES_PER_MEMBER) return null;
    items.set(id, quantity);
  }
  return items;
}

export async function POST(req: Request) {
  try {
    const cookieStore = cookies();
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          get(name: string) {
            return cookieStore.get(name)?.value;
          },
        },
      }
    );

    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const {
      orderType = "pro_initial",
      cardQuantity: requestedQuantity = 1,
      designUrl = null,
      designMode = "team_assist",
      shippingAddress = {},
      idempotencyKey,
      couponCode = null,
      teamItems: requestedTeamItems = null,
    } = body;
    const cardQuantity = wholeQuantity(requestedQuantity);
    const billing: BillingDetails = {
      outsideKarnataka: body.billing?.outsideKarnataka === true,
      state: typeof body.billing?.state === "string" ? body.billing.state : "",
      gstin: typeof body.billing?.gstin === "string" ? body.billing.gstin : "",
      email: typeof body.billing?.email === "string" ? body.billing.email.trim() : user.email ?? "",
    };
    const billingError = validateBillingDetails(billing);
    if (billingError) {
      return NextResponse.json({ error: billingError }, { status: 400 });
    }

    // Check if an existing order with this idempotency key already exists to prevent double charges
    if (idempotencyKey) {
      const { data: existingOrder } = await supabase
        .from("orders")
        .select("*")
        .eq("idempotency_key", idempotencyKey)
        .maybeSingle();

      if (existingOrder && existingOrder.razorpay_order_id) {
        return NextResponse.json({
          orderId: existingOrder.id,
          razorpayOrderId: existingOrder.razorpay_order_id,
          amount: Math.round(Number(existingOrder.total_amount) * 100),
          currency: "INR",
          key: process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || process.env.RAZORPAY_KEY_ID || "",
          isExisting: true,
        });
      }
    }

    // Fetch user profile and current card counts
    const { data: profile } = await supabase
      .from("profiles")
      .select("*")
      .eq("id", user.id)
      .single();

    if (!profile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    }

    if (profile.is_admin || profile.role === "admin" || profile.role === "designer") {
      return NextResponse.json(
        { error: "Staff accounts cannot make subscription purchases" },
        { status: 403 }
      );
    }

    // Calculate accurate dynamic tier pricing
    let calculation: { unitPrice: number; totalAmount: number; cardQuantity: number };
    let appliedCoupon: { code: string; campaign_manager_id: string } | null = null;
    let discountAmount = 0;
    let lines: QuoteLine[];
    let teamItems: { employeeId: string; name: string; quantity: number }[] = [];

    if (orderType === "pro_initial") {
      const res = calculateInitialProCost(cardQuantity);
      lines = orderLines.proInitial(res.totalAmount - res.extraCost, res.extraCards, 500);
      calculation = {
        unitPrice: res.unitPrice,
        totalAmount: res.totalAmount,
        cardQuantity: res.cardQuantity,
      };

      // Referral Discount check: ₹200 / ₹300 / ₹500 off if referee entered a valid partner coupon code
      const requestedCoupon = (couponCode || profile.referred_by_code || "").trim().toUpperCase();
      const couponTier = parseDiscountFromCouponCode(requestedCoupon);

      if (requestedCoupon && couponTier) {
        const { data: cpn } = await supabase
          .from("campaign_coupons")
          .select("id, code, campaign_manager_id, discount_amount")
          .eq("code", requestedCoupon)
          .maybeSingle();

        if (cpn && cpn.campaign_manager_id !== user.id) {
          appliedCoupon = cpn;
          discountAmount = Number((cpn as any).discount_amount) || couponTier;
        }
      }
    } else if (orderType === "primary_card_addon") {
      const res = calculatePrimaryCardAddonCost(cardQuantity);
      lines = orderLines.primaryCards(res.cardQuantity, res.unitPrice);
      calculation = {
        unitPrice: res.unitPrice,
        totalAmount: res.totalAmount,
        cardQuantity: res.cardQuantity,
      };
    } else if (orderType === "team_card_addon") {
      // Extra copies of existing team members' cards, at the same price as extra primary cards.
      const wanted = parseTeamItems(requestedTeamItems);
      if (!wanted) {
        return NextResponse.json({ error: "Please select the team members to order cards for." }, { status: 400 });
      }
      const { data: members, error: membersErr } = await supabase
        .from("employees")
        .select("id, name")
        .eq("owner_id", user.id)
        .eq("is_active", true);
      if (membersErr) throw new Error(membersErr.message);
      teamItems = (members ?? [])
        .filter((m) => wanted.has(m.id))
        .map((m) => ({ employeeId: m.id, name: m.name || "Team member", quantity: wanted.get(m.id)! }));
      if (teamItems.length !== wanted.size) {
        return NextResponse.json(
          { error: "Some of the selected team members are no longer active. Please select again." },
          { status: 400 }
        );
      }
      const res = calculatePrimaryCardAddonCost(teamItems.reduce((sum, t) => sum + t.quantity, 0));
      lines = orderLines.teamCards(teamItems, res.unitPrice);
      calculation = res;
    } else if (orderType === "team_addon") {
      const { count: teamCount } = await supabase
        .from("employees")
        .select("id", { count: "exact", head: true })
        .eq("owner_id", user.id);

      // Branches use card slots too, and count towards the volume price.
      // Primary subscription is always 1 seat (extra physical primary cards are one-time ₹500 cards).
      const branchCount = await countBranches(supabase, user.id);
      const currentTotal = 1 + (teamCount || 0) + branchCount;
      const res = calculateTeamAddonCost(currentTotal, cardQuantity);
      lines = orderLines.teamSlots(cardQuantity, res.unitPrice);
      calculation = {
        unitPrice: res.unitPrice,
        totalAmount: res.totalAmount,
        cardQuantity,
      };
    } else if (orderType === "renewal") {
      const { count: teamCount } = await supabase
        .from("employees")
        .select("id", { count: "exact", head: true })
        .eq("owner_id", user.id)
        .neq("status", "cancelled");

      // Every active card renews: 1 primary subscription + team members + branches.
      // Extra ₹500 physical primary cards are one-time hardware costs and are NOT billed on renewal.
      const branchCount = await countBranches(supabase, user.id);
      const res = calculateRenewalCost(1, (teamCount || 0) + branchCount);
      lines = orderLines.renewal(res.totalCards, res.unitPrice);
      calculation = {
        unitPrice: res.unitPrice,
        totalAmount: res.totalAmount,
        cardQuantity: res.totalCards,
      };
    } else {
      return NextResponse.json({ error: "Invalid order type" }, { status: 400 });
    }

    // Delivery charge and GST on top; this is what the customer pays and what the invoice shows.
    const quote = {
      ...buildQuote({
        orderType: orderType as OrderType,
        lines,
        discount: discountAmount,
        outsideKarnataka: billing.outsideKarnataka,
      }),
      planStartedAt: profile.subscription_started_at ?? null,
      planExpiresAt: profile.membership_expires_at ?? null,
      planIsTrial: profile.subscription_plan === "trial",
    };
    const amountInPaise = Math.round(quote.total * 100);
    const receipt = `rcpt_${user.id.slice(0, 8)}_${Date.now().toString().slice(-6)}`;

    const razorpay = getRazorpayClient();
    if (!razorpay) {
      return NextResponse.json(
        {
          error:
            "Razorpay API keys are not configured. Please add NEXT_PUBLIC_RAZORPAY_KEY_ID (e.g. rzp_test_...) and RAZORPAY_KEY_SECRET in your .env file to enable payments.",
        },
        { status: 400 }
      );
    }

    const rzpOrder = await razorpay.orders.create({
      amount: amountInPaise,
      currency: "INR",
      receipt,
      // The payment check reads these back from Razorpay, so what was bought
      // can't be changed from the browser.
      notes: {
        userId: user.id,
        orderType,
        cardQuantity: calculation.cardQuantity,
        unitPrice: calculation.unitPrice,
        totalAmount: quote.total,
        discountAmount,
        couponCode: appliedCoupon?.code || profile.referred_by_code || "",
        referrerId: appliedCoupon?.campaign_manager_id || profile.referred_by || "",
        businessName: profile.business_name || profile.owner_name || "",
      },
    });

    // Keep what was quoted, so the payment check and the invoice use exactly these
    // figures. Without it there would be no invoice, so don't take the payment.
    const shipping = {
      ...(shippingAddress && typeof shippingAddress === "object" ? shippingAddress : {}),
      state: billingState(billing),
    };
    const { error: checkoutErr } = await createAdminClient()
      .from("payment_checkouts")
      .insert({
        razorpay_order_id: rzpOrder.id,
        profile_id: user.id,
        order_type: orderType,
        quote,
        buyer: buildInvoiceBuyer({ profile, shipping, state: shipping.state, gstin: billing.gstin, email: billing.email }),
        shipping_address: shipping,
        team_items: teamItems,
        design_url: typeof designUrl === "string" ? designUrl : null,
        design_mode: designMode === "uploaded" ? "uploaded" : "team_assist",
      });
    if (checkoutErr) {
      console.error("[payments] could not save the checkout:", checkoutErr.message);
      return NextResponse.json({ error: "Could not start the payment. Please try again." }, { status: 500 });
    }

    return NextResponse.json({
      razorpayOrderId: rzpOrder.id,
      amount: amountInPaise,
      currency: "INR",
      key: process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || process.env.RAZORPAY_KEY_ID || "",
      orderType,
      cardQuantity: calculation.cardQuantity,
      unitPrice: calculation.unitPrice,
      totalAmount: quote.total,
      discountAmount,
      couponCode: appliedCoupon?.code || profile.referred_by_code || null,
    });
  } catch (err: any) {
    console.error("Create order exception:", err);
    return NextResponse.json(
      { error: err.message || "Failed to initialize checkout" },
      { status: 500 }
    );
  }
}
