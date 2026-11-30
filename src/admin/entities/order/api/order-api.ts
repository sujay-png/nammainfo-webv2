import type { AdminOrder, OrderStats, OrderStatus } from "../model/types";

export interface OrdersResponse {
  orders: AdminOrder[];
  stats: OrderStats;
}

let ordersCache: { data: OrdersResponse; timestamp: number } | null = null;
let ordersInFlight: Promise<OrdersResponse> | null = null;
let orderCountsInFlight: Promise<OrderStats> | null = null;
let ordersCacheGeneration = 0;
const ORDERS_CACHE_TTL_MS = 30_000; // 30 seconds

export function invalidateOrdersCache() {
  ordersCache = null;
  ordersInFlight = null;
  orderCountsInFlight = null;
  ordersCacheGeneration++;
}

export async function fetchAdminOrders(forceRefresh = false): Promise<OrdersResponse> {
  if (!forceRefresh && ordersCache && Date.now() - ordersCache.timestamp < ORDERS_CACHE_TTL_MS) {
    return ordersCache.data;
  }

  if (!forceRefresh && ordersInFlight) {
    return ordersInFlight;
  }

  const generation = ordersCacheGeneration;
  const promise = (async () => {
    const res = await fetch("/api/admin/orders", {
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
    });

    if (!res.ok) {
      const errorData = await res.json().catch(() => ({}));
      throw new Error(errorData.error || "Failed to load orders");
    }

    const data: OrdersResponse = await res.json();
    if (generation === ordersCacheGeneration) {
      ordersCache = { data, timestamp: Date.now() };
    }
    return data;
  })().finally(() => {
    if (ordersInFlight === promise) {
      ordersInFlight = null;
    }
  });

  ordersInFlight = promise;
  return promise;
}

export async function fetchAdminOrderCounts(): Promise<OrderStats> {
  if (ordersCache && Date.now() - ordersCache.timestamp < ORDERS_CACHE_TTL_MS) {
    return ordersCache.data.stats;
  }

  if (ordersInFlight) {
    const full = await ordersInFlight;
    return full.stats;
  }

  if (orderCountsInFlight) {
    return orderCountsInFlight;
  }

  const promise = (async () => {
    const res = await fetch("/api/admin/orders?countsOnly=1", {
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
    });

    if (!res.ok) {
      const errorData = await res.json().catch(() => ({}));
      throw new Error(errorData.error || "Failed to load order counts");
    }

    const data: { stats: OrderStats } = await res.json();
    return data.stats;
  })().finally(() => {
    if (orderCountsInFlight === promise) {
      orderCountsInFlight = null;
    }
  });

  orderCountsInFlight = promise;
  return promise;
}

export async function updateAdminOrderStatus(
  orderId: string,
  status: OrderStatus
): Promise<{ success: boolean; orderId: string; status: OrderStatus }> {
  const res = await fetch("/api/admin/orders", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ orderId, status }),
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || "Failed to update order status");
  }

  invalidateOrdersCache();
  return res.json();
}

export async function deleteAdminOrder(orderId: string): Promise<boolean> {
  const res = await fetch(`/api/admin/orders?id=${encodeURIComponent(orderId)}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || "Failed to delete order");
  }

  invalidateOrdersCache();
  return true;
}

/** Last loaded orders (even if older than the TTL), so a view can paint at once and refresh after. */
export function peekAdminOrdersCache(): OrdersResponse | null {
  return ordersCache?.data ?? null;
}
