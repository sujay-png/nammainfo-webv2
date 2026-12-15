export type OrderStatus = "under_review" | "on_work" | "card_designed" | "ready_to_dispatch" | "out_for_delivery" | "delivered" | "cancelled";
export type { OrderType } from "@/lib/billing/gst";
import type { OrderType } from "@/lib/billing/gst";
import type { InvoiceSummary } from "@/lib/invoices/service";
export type DesignMode = "uploaded" | "team_assist";

export interface CustomCardDetails {
  mode?: "uploaded_card" | "custom_details";
  fileName?: string;
  fileUrl?: string | null;
  companyName?: string;
  ownerName?: string;
  contactNumber?: string;
  companyAddress?: string;
  logoUrl?: string | null;
  designNotes?: string;
}

export interface ShippingAddress {
  fullName?: string;
  phone?: string;
  street?: string;
  city?: string;
  state?: string;
  pincode?: string;
  notes?: string;
  cardDetails?: CustomCardDetails;
}

export interface AdminOrder {
  id: string;
  profileId: string;
  businessName: string;
  ownerName: string;
  email: string | null;
  phone: string | null;
  avatarUrl?: string | null;
  orderType: OrderType;
  cardQuantity: number;
  unitPrice: number;
  totalAmount: number;
  status: OrderStatus;
  designUrl: string | null;
  designMode: DesignMode;
  shippingAddress: ShippingAddress;
  cardDetails?: CustomCardDetails;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  /** Tax invoice, if one was issued (orders from before GST billing have none). */
  invoice?: InvoiceSummary | null;
  createdAt: string;
  updatedAt: string;
}

export interface OrderStats {
  totalOrders: number;
  underReviewCount: number;
  inProductionCount: number;
  cardDesignedCount?: number;
  readyToDispatchCount?: number;
  outForDeliveryCount?: number;
  deliveredCount: number;
  totalRevenue: number;
}

export type OrderFilterTab =
  | "all"
  | "under_review"
  | "card_designed"
  | "ready_to_dispatch"
  | "out_for_delivery"
  | "delivered"
  | "on_work";

export interface OrderFilters {
  search: string;
  tab: OrderFilterTab;
}
