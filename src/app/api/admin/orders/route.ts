import { NextResponse } from "next/server";
import { requireAdminAuth, requireStaffAuth } from "@/admin/shared/lib/admin-auth";
import type { OrderStatus, OrderType, DesignMode, AdminOrder, OrderStats } from "@/admin/entities/order/model/types";
import { legacyOrderStatusToStage, stageToLegacyOrderStatus } from "@/lib/fulfillment/state-machine";
import { transitionFulfillmentJobStage } from "@/lib/fulfillment/service";
import { fetchAllRows } from "@/lib/supabase/fetch-all-rows";
import { getInvoiceSummaries } from "@/lib/invoices/service";

export const dynamic = "force-dynamic";

const ORDER_COLUMNS =
  "id, profile_id, order_type, card_quantity, unit_price, total_amount, status, design_url, design_mode, shipping_address, razorpay_order_id, razorpay_payment_id, created_at, updated_at";

function deriveDynamicOrderStatus(rawStatus: string, cardProcess?: any): OrderStatus {
  if (rawStatus === "cancelled") return "cancelled";
  if (!cardProcess || typeof cardProcess !== "object") {
    return (rawStatus as OrderStatus) || "under_review";
  }

  if (cardProcess.card_delivered?.completed) {
    return "delivered";
  }
  if (cardProcess.card_posted?.completed) {
    return "out_for_delivery";
  }
  if (cardProcess.card_printed_approved?.completed) {
    return "ready_to_dispatch";
  }
  if (cardProcess.customer_responded_designing?.completed) {
    return "card_designed";
  }
  if (cardProcess.greetings_sent?.completed) {
    return "under_review";
  }

  return (rawStatus as OrderStatus) || "under_review";
}

export async function GET(request: Request) {
  const auth = await requireStaffAuth(request);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    const supabase = auth.adminSupabase;

    // 1. Fetch all orders ordered by creation date (paged past Supabase 1,000-row cap)
    const { data: ordersData, error: ordersError } = await fetchAllRows((from, to) =>
      supabase
        .from("orders")
        .select(ORDER_COLUMNS)
        .order("created_at", { ascending: false })
        .range(from, to)
    );

    if (ordersError) {
      console.error("[Admin API] Error fetching orders:", ordersError);
      return NextResponse.json({ error: ordersError.message }, { status: 500 });
    }

    const rawOrders = ordersData || [];

    // 2. Fetch associated profiles + fulfillment_jobs in parallel
    const profileIds = Array.from(new Set(rawOrders.map((o: any) => o.profile_id).filter(Boolean)));
    const orderIds = rawOrders.map((o: any) => o.id).filter(Boolean);
    const profileMap = new Map<string, any>();
    const jobByOrderId = new Map<string, any>();

    const [profilesRes, jobsRes, invoices] = await Promise.all([
      profileIds.length > 0
        ? supabase
            .from("profiles")
            .select("id, business_name, owner_name, email, phone, avatar_url, logo_url, username, slug, card_process")
            .in("id", profileIds)
        : Promise.resolve({ data: [], error: null }),
      orderIds.length > 0
        ? Promise.resolve(
            supabase
              .from("fulfillment_jobs")
              .select("id, order_id, stage")
              .in("order_id", orderIds)
          ).catch(() => ({ data: [] as any[], error: null }))
        : Promise.resolve({ data: [], error: null }),
      getInvoiceSummaries(supabase, orderIds),
    ]);

    if (!profilesRes.error && profilesRes.data) {
      for (const p of profilesRes.data) {
        profileMap.set(p.id, p);
      }
    }
    for (const j of (jobsRes as any)?.data || []) {
      if (j.order_id) jobByOrderId.set(j.order_id, j);
    }

    // 3. Transform to clean AdminOrder model with per-order fulfillment status
    const orders: AdminOrder[] = rawOrders.map((o: any) => {
      const profile = profileMap.get(o.profile_id);
      const shipping = (o.shipping_address || {}) as any;
      const linkedJob = jobByOrderId.get(o.id);
      const computedStatus: OrderStatus = linkedJob
        ? stageToLegacyOrderStatus(linkedJob.stage)
        : deriveDynamicOrderStatus(o.status, profile?.card_process);

      return {
        id: o.id,
        profileId: o.profile_id,
        businessName: profile?.business_name || profile?.username || "Unnamed Business",
        ownerName: profile?.owner_name || shipping.fullName || "Account Owner",
        email: profile?.email || null,
        phone: profile?.phone || shipping.phone || null,
        avatarUrl: profile?.avatar_url || profile?.logo_url || null,
        orderType: (o.order_type as OrderType) || "pro_initial",
        cardQuantity: Number(o.card_quantity || 1),
        unitPrice: Number(o.unit_price || 0),
        totalAmount: Number(o.total_amount || 0),
        status: computedStatus,
        designUrl: o.design_url || null,
        designMode: (o.design_mode as DesignMode) || "team_assist",
        shippingAddress: {
          fullName: shipping.fullName || profile?.owner_name || "",
          phone: shipping.phone || profile?.phone || "",
          street: shipping.street || "",
          city: shipping.city || "",
          state: shipping.state || "",
          pincode: shipping.pincode || "",
          notes: shipping.notes || "",
          cardDetails: shipping.cardDetails || undefined,
        },
        cardDetails: shipping.cardDetails || undefined,
        razorpayOrderId: o.razorpay_order_id || null,
        razorpayPaymentId: o.razorpay_payment_id || null,
        invoice: invoices.get(o.id) ?? null,
        createdAt: o.created_at,
        updatedAt: o.updated_at || o.created_at,
      };
    });

    const url = new URL(request.url);
    const countsOnly = url.searchParams.get("countsOnly") === "1";

    // 4. Calculate KPI statistics
    let underReviewCount = 0;
    let cardDesignedCount = 0;
    let readyToDispatchCount = 0;
    let outForDeliveryCount = 0;
    let inProductionCount = 0;
    let deliveredCount = 0;
    let totalRevenue = 0;

    for (const ord of orders) {
      if (ord.status === "under_review") underReviewCount++;
      else if (ord.status === "card_designed" || ord.status === "on_work") {
        cardDesignedCount++;
        inProductionCount++;
      } else if (ord.status === "ready_to_dispatch") readyToDispatchCount++;
      else if (ord.status === "out_for_delivery") outForDeliveryCount++;
      else if (ord.status === "delivered") deliveredCount++;

      totalRevenue += ord.totalAmount;
    }

    const stats: OrderStats = {
      totalOrders: orders.length,
      underReviewCount,
      inProductionCount,
      cardDesignedCount,
      readyToDispatchCount,
      outForDeliveryCount,
      deliveredCount,
      totalRevenue,
    };

    if (countsOnly) {
      return NextResponse.json({ stats });
    }

    return NextResponse.json({ orders, stats });
  } catch (err: any) {
    console.error("[Admin API] Failed to fetch orders:", err);
    return NextResponse.json({ error: err.message || "Failed to load orders" }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const auth = await requireAdminAuth(request);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    const supabase = auth.adminSupabase;
    const body = await request.json();
    const { orderId, status } = body;

    if (!orderId || !status) {
      return NextResponse.json({ error: "orderId and status are required" }, { status: 400 });
    }

    const allowedStatuses: OrderStatus[] = [
      "under_review",
      "on_work",
      "card_designed",
      "ready_to_dispatch",
      "out_for_delivery",
      "delivered",
      "cancelled",
    ];
    if (!allowedStatuses.includes(status)) {
      return NextResponse.json(
        { error: `Invalid status. Allowed values: ${allowedStatuses.join(", ")}` },
        { status: 400 }
      );
    }

    // Sync via fulfillment_job if linked
    const { data: linkedJob } = await supabase
      .from("fulfillment_jobs")
      .select("id")
      .eq("order_id", orderId)
      .maybeSingle();

    if (linkedJob?.id) {
      const res = await transitionFulfillmentJobStage(supabase, {
        jobId: linkedJob.id,
        toStage: legacyOrderStatusToStage(status),
        actor: { id: auth.userId, role: "admin" },
      });
      if (!res.ok) {
        return NextResponse.json({ error: res.error }, { status: res.status });
      }
      return NextResponse.json({ success: true, orderId, status });
    }

    const { error: updateError } = await supabase
      .from("orders")
      .update({
        status,
        updated_at: new Date().toISOString(),
      })
      .eq("id", orderId);

    if (updateError) {
      console.error("[Admin API] Failed to update order status:", updateError);
      return NextResponse.json({ error: updateError.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, orderId, status });
  } catch (err: any) {
    console.error("[Admin API] Error in PATCH order:", err);
    return NextResponse.json({ error: err.message || "Failed to update order" }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const auth = await requireAdminAuth(request);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    const supabase = auth.adminSupabase;
    const { searchParams } = new URL(request.url);
    const orderId = searchParams.get("id");

    if (!orderId) {
      return NextResponse.json({ error: "orderId query parameter is required" }, { status: 400 });
    }

    const { error: deleteError } = await supabase
      .from("orders")
      .delete()
      .eq("id", orderId);

    if (deleteError) {
      console.error("[Admin API] Failed to delete order:", deleteError);
      return NextResponse.json({ error: deleteError.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, orderId });
  } catch (err: any) {
    console.error("[Admin API] Error in DELETE order:", err);
    return NextResponse.json({ error: err.message || "Failed to delete order" }, { status: 500 });
  }
}
