/* ------------------------------------------------------------------ */
/*  Hand-written types matching the live Supabase schema               */
/* ------------------------------------------------------------------ */

export type PostType = "announcement" | "event" | "update";

export interface SocialLink {
  platform: string;
  url: string;
  label?: string;
}

export interface ServiceItem {
  name: string;
  description?: string;
  price?: string;
  image_url?: string;
  category?: string;
  /** How this item's category is offered, chosen per category in Services & Products:
   *  products: retailer | manufacturer | wholesaler | distributor;
   *  services: service_provider | agency | freelancer. See features/business-type/lib/business-types.ts */
  role?: string;
}

export interface GalleryItem {
  url: string;
  caption?: string;
  category?: string;
}

export interface BankAccount {
  bank_name: string;
  account_holder: string;
  account_number: string;
  ifsc: string;
  upi_id?: string;
}

/* ---- Profiles ---------------------------------------------------- */

export interface Profile {
  id: string;
  business_name: string | null;
  owner_name: string | null;
  job_title: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  bio: string | null;
  avatar_url: string | null;
  slug: string;
  created_at: string;
  logo_url: string | null;
  card_designed: boolean;
  username: string | null;
  is_member: boolean;
  membership_expires_at: string | null;
  years_in_business: number | null;
  clients_served: number | null;
  coverage_area: string | null;
  services: ServiceItem[];
  gallery: GalleryItem[];
  social_links: SocialLink[];
  bank_accounts: BankAccount[];
  brochure_url: string | null;
  address: string | null;
  city?: string | null;
  pincode?: string | null;
  gst_number: string | null;
  cover_url: string | null;
  // Added for web — will be migrated
  google_place_id: string | null;
  /** Google Maps link for "Get Directions" (separate from the reviews link). */
  maps_url?: string | null;
  /** retailer | wholesaler | distributor | manufacturer | service_provider | agency */
  business_type?: string | null;
  products: ServiceItem[];
  /** Customer testimonials (migration 20261104). See features/testimonials/types.ts */
  testimonials?: import("@/features/testimonials/types").Testimonial[];
  /** Clients with optional logo + website (migration 20261104). See features/clients/types.ts */
  clients?: import("@/features/clients/types").ClientItem[];
  /** Up to 3 buttons under "Add to Contacts" (migration 20261123). See features/custom-links/types.ts */
  custom_links?: import("@/features/custom-links/types").CustomLink[];
  /** Menu, price list… buttons next to the brochure (migration 20261123). */
  custom_buttons?: import("@/features/custom-links/types").CustomButton[];
  /** Owner's WhatsApp greeting messages 2-5 (migration 20261123). See features/whatsapp-greet/types.ts */
  greeting_templates?: import("@/features/whatsapp-greet/types").GreetingTemplate[];
  /** Contact label groups, e.g. "BBB events" (migration 20261201). */
  contact_label_groups?: import("@/features/contacts/lib/labels").LabelGroup[];
  theme: string;
  is_admin?: boolean;
  role?: "user" | "admin" | "designer" | "campaign_manager" | null;
  status?: "active" | "suspended" | "expired" | "pending";
  is_campaign_manager?: boolean;
  referred_by?: string | null;
  referred_by_code?: string | null;
  subscription_plan?: string;
  primary_card_count?: number;
  purchased_id_count?: number;
  subscription_started_at?: string | null;
  default_card_template_url?: string | null;
  default_card_design_notes?: string | null;

  // 100-Day Free Trial & Milestone Follow-ups
  trial_status?: "none" | "pending_approval" | "approved" | "rejected" | null;
  trial_coupon_code?: string | null;
  trial_requested_at?: string | null;
  trial_approved_at?: string | null;
  trial_extension_days?: number;
  trial_follow_up_milestone?: number;
  trial_follow_up_status?: "unattended" | "attended" | null;
  trial_follow_up_notes?: string | null;
}

export type ProfileInsert = Partial<Profile> & { id: string };
export type ProfileUpdate = Partial<Omit<Profile, "id" | "created_at">>;

/* ---- Cards ------------------------------------------------------- */

export interface Card {
  id: string;
  profile_id: string;
  public_slug: string;
  is_active: boolean;
  tap_count: number;
  created_at: string;
  physical_card_ordered: boolean;
}

export type CardInsert = Partial<Card> & { profile_id: string };
export type CardUpdate = Partial<Omit<Card, "id">>;

/* ---- Connections ------------------------------------------------- */

export interface Connection {
  id: string;
  user_id: string;
  connected_user_id: string;
  /** A team member's card (migration 20261213); NULL = the business's main card. */
  employee_id?: string | null;
  category?: string | null;
  created_at: string;
}

/* ---- Posts -------------------------------------------------------- */

export interface Post {
  id: string;
  profile_id: string;
  content: string;
  post_type: PostType;
  media_url: string | null;
  event_date: string | null;
  created_at: string;
}

/* ---- Reviews ----------------------------------------------------- */

export interface Review {
  id: string;
  profile_id: string;
  reviewer_name: string;
  reviewer_email: string | null;
  rating: number;
  comment: string | null;
  created_at: string;
}

/* ---- Employees --------------------------------------------------- */

export interface Employee {
  id: string;
  owner_id: string;
  name: string;
  designation: string;
  email: string | null;
  phone: string | null;
  slug: string;
  avatar_url: string | null;
  cover_url: string | null;
  is_active: boolean;
  is_premium?: boolean;
  subscription_started_at?: string | null;
  subscription_expires_at?: string | null;
  status?: "active" | "suspended" | "unassigned";
  /** Set once the owner gives this employee a login (Team page). */
  user_id?: string | null;
  login_email?: string | null;
  login_enabled?: boolean;
  /** Branch this member works at (migration 20261112). NULL = main office. */
  branch_id?: string | null;
  card_design_mode?: "company_template" | "custom_upload" | "team_assist" | null;
  card_design_url?: string | null;
  card_design_notes?: string | null;
  created_at: string;
}

/* ---- Contacts (visitors who shared their details on a card) ---- */

export interface ContactRow {
  id: string;
  owner_id: string;
  employee_id: string | null;
  name: string;
  phone: string | null;
  email: string | null;
  category: string;
  note: string | null;
  visitor_user_id: string | null;
  source: string;
  visits: number;
  created_at: string;
  last_seen_at: string;
  /** Photo of the visitor's business card (private storage path), if they added one. */
  card_front_path: string | null;
  card_back_path: string | null;
  /** Branch page the visitor came from (migration 20261112). */
  branch_id?: string | null;
}

/* ---- Database type (for Supabase client generic) ----------------- */

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyRelationship = { foreignKeyName: string; columns: string[]; isOneToOne: boolean; referencedRelation: string; referencedColumns: string[] };

export interface Database {
  public: {
    Tables: {
      profiles: {
        Row: Profile;
        Insert: Record<string, any>;
        Update: Record<string, any>;
        Relationships: AnyRelationship[];
      };
      cards: {
        Row: Card;
        Insert: Record<string, any>;
        Update: Record<string, any>;
        Relationships: AnyRelationship[];
      };
      contacts: {
        Row: ContactRow;
        Insert: Record<string, any>;
        Update: Record<string, any>;
        Relationships: AnyRelationship[];
      };
      connections: {
        Row: Connection;
        Insert: Record<string, any>;
        Update: Record<string, any>;
        Relationships: AnyRelationship[];
      };
      posts: {
        Row: Post;
        Insert: Record<string, any>;
        Update: Record<string, any>;
        Relationships: AnyRelationship[];
      };
      reviews: {
        Row: Review;
        Insert: Record<string, any>;
        Update: Record<string, any>;
        Relationships: AnyRelationship[];
      };
      employees: {
        Row: Employee;
        Insert: Record<string, any>;
        Update: Record<string, any>;
        Relationships: AnyRelationship[];
      };
      branches: {
        Row: import("@/features/branches/types").Branch;
        Insert: Record<string, any>;
        Update: Record<string, any>;
        Relationships: AnyRelationship[];
      };
      campaign_coupons: {
        Row: CampaignCoupon;
        Insert: Record<string, any>;
        Update: Record<string, any>;
        Relationships: AnyRelationship[];
      };
      referrals: {
        Row: Referral;
        Insert: Record<string, any>;
        Update: Record<string, any>;
        Relationships: AnyRelationship[];
      };
      campaign_withdrawals: {
        Row: CampaignWithdrawal;
        Insert: Record<string, any>;
        Update: Record<string, any>;
        Relationships: AnyRelationship[];
      };
    };
    Views: { [_ in never]: never };
    Functions: { [_ in never]: never };
    Enums: { [_ in never]: never };
    CompositeTypes: { [_ in never]: never };
  };
}

/* ---- Campaign & Referrals ---------------------------------------- */

export interface CampaignCoupon {
  id: string;
  campaign_manager_id: string;
  code: string;
  discount_amount: number;
  reward_amount: number;
  created_at: string;
  updated_at: string;
}

export interface Referral {
  id: string;
  campaign_manager_id: string;
  referred_user_id: string;
  coupon_code: string | null;
  source: "link" | "coupon" | "card";
  status: "pending" | "converted" | "claimed" | "expired";
  amount_pending: number;
  amount_converted: number;
  amount_transferred: number;
  converted_at: string | null;
  renewal_count: number;
  created_at: string;
  updated_at: string;
  // Joined fields when queried
  profile?: Profile;
}

export interface CampaignWithdrawal {
  id: string;
  campaign_manager_id: string;
  amount: number;
  payout_method: "bank_transfer" | "upi";
  account_details: {
    account_holder?: string;
    bank_name?: string;
    account_number?: string;
    ifsc?: string;
    upi_id?: string;
    holder_name?: string;
  };
  status: "pending" | "transferred" | "rejected";
  notes?: string | null;
  created_at: string;
  transferred_at?: string | null;
  transferred_by?: string | null;
  // Joined fields when queried
  manager?: Profile;
}

