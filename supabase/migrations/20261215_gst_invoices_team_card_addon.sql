-- Migration: GST invoices, checkout records and additional team member cards
-- Date: 2026-12-15
--
--   1. orders.order_type accepts 'team_card_addon' (extra copies of a team
--      member's existing card; it does not add a team slot).
--   2. payment_checkouts: what the server quoted for each Razorpay order
--      (price, GST, buyer, delivery address, chosen team members). Written
--      before payment, so the webhook has the same details as checkout.
--   3. invoices + issue_invoice(): one tax invoice per order, numbered
--      ADINI-<financial year>-<month><serial>, e.g. ADINI-2627-12001.
--      The financial year runs April to March, the serial restarts each month,
--      and dates are in Indian time. GST allows at most 16 characters.
--   4. Email status of each invoice (sent through Resend, retried daily).

-- 1. Order types
alter table public.orders drop constraint if exists orders_order_type_check;
alter table public.orders add constraint orders_order_type_check
  check (order_type in ('pro_initial', 'team_addon', 'renewal', 'primary_card_addon', 'team_card_addon'));

-- 2. Checkout records (server only: RLS on, no policies)
create table if not exists public.payment_checkouts (
  razorpay_order_id text primary key,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  order_type text not null,
  quote jsonb not null,
  buyer jsonb not null,
  shipping_address jsonb not null default '{}'::jsonb,
  team_items jsonb not null default '[]'::jsonb,
  design_url text,
  design_mode text,
  created_at timestamptz not null default now()
);

create index if not exists idx_payment_checkouts_profile_id on public.payment_checkouts (profile_id);

alter table public.payment_checkouts enable row level security;
revoke all on public.payment_checkouts from anon, authenticated;
grant all on public.payment_checkouts to service_role;

-- 3. Invoices. Kept when an order or account is deleted, because tax records
--    must be. `data` is a full copy of everything printed on the invoice.
create table if not exists public.invoice_counters (
  period text primary key,
  last_serial integer not null
);

alter table public.invoice_counters enable row level security;
revoke all on public.invoice_counters from anon, authenticated;
grant all on public.invoice_counters to service_role;

create table if not exists public.invoices (
  id uuid primary key default gen_random_uuid(),
  invoice_number text not null unique,
  order_id uuid unique references public.orders(id) on delete set null,
  profile_id uuid references public.profiles(id) on delete set null,
  issued_at timestamptz not null,
  taxable_amount numeric(12, 2) not null,
  cgst numeric(12, 2) not null,
  sgst numeric(12, 2) not null,
  igst numeric(12, 2) not null,
  total_amount numeric(12, 2) not null,
  data jsonb not null,
  created_at timestamptz not null default now()
);

-- Email delivery status
alter table public.invoices add column if not exists email_to text;
alter table public.invoices add column if not exists emailed_at timestamptz;
alter table public.invoices add column if not exists email_attempts integer not null default 0;
alter table public.invoices add column if not exists email_claimed_at timestamptz;
alter table public.invoices add column if not exists email_error text;
-- False for invoices an admin creates for old payments: sent only by hand.
alter table public.invoices add column if not exists auto_email boolean not null default true;

create index if not exists idx_invoices_unsent on public.invoices (issued_at) where emailed_at is null;
create index if not exists idx_invoices_profile_id on public.invoices (profile_id);
create index if not exists idx_invoices_issued_at on public.invoices (issued_at desc);

alter table public.invoices enable row level security;
revoke all on public.invoices from anon, authenticated;
grant all on public.invoices to service_role;
grant select on public.invoices to authenticated;

drop policy if exists "Owners and admins read invoices" on public.invoices;
create policy "Owners and admins read invoices"
  on public.invoices for select
  to authenticated
  using (profile_id = auth.uid() or public.is_admin());

-- Creates the invoice for an order, or returns the one it already has.
-- The serial and the invoice are saved together, so numbers have no gaps.
create or replace function public.issue_invoice(
  p_order_id uuid,
  p_profile_id uuid,
  p_data jsonb,
  p_issued_at timestamptz default now()
)
returns public.invoices
language plpgsql
security definer
set search_path = public
as $$
declare
  v_invoice public.invoices;
  v_quote jsonb := p_data -> 'quote';
  v_local timestamp := p_issued_at at time zone 'Asia/Kolkata';
  v_start_year integer;
  v_period text;
  v_serial integer;
begin
  -- Checkout and the Razorpay webhook can arrive together for one order.
  perform pg_advisory_xact_lock(hashtext('issue_invoice:' || p_order_id::text));

  select * into v_invoice from public.invoices where order_id = p_order_id;
  if found then
    return v_invoice;
  end if;

  v_start_year := extract(year from v_local)::integer
                  - case when extract(month from v_local) < 4 then 1 else 0 end;
  v_period := lpad((v_start_year % 100)::text, 2, '0')
              || lpad(((v_start_year + 1) % 100)::text, 2, '0')
              || '-' || to_char(v_local, 'MM');

  insert into public.invoice_counters as c (period, last_serial)
  values (v_period, 1)
  on conflict (period) do update set last_serial = c.last_serial + 1
  returning last_serial into v_serial;

  insert into public.invoices (
    invoice_number, order_id, profile_id, issued_at,
    taxable_amount, cgst, sgst, igst, total_amount, data, email_to, auto_email
  )
  values (
    'ADINI-' || v_period || lpad(v_serial::text, greatest(3, length(v_serial::text)), '0'),
    p_order_id, p_profile_id, p_issued_at,
    (v_quote ->> 'taxable')::numeric,
    (v_quote ->> 'cgst')::numeric,
    (v_quote ->> 'sgst')::numeric,
    (v_quote ->> 'igst')::numeric,
    (v_quote ->> 'total')::numeric,
    p_data,
    nullif(p_data -> 'buyer' ->> 'email', ''),
    coalesce((p_data ->> 'autoEmail')::boolean, true)
  )
  returning * into v_invoice;

  return v_invoice;
end;
$$;

revoke all on function public.issue_invoice(uuid, uuid, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.issue_invoice(uuid, uuid, jsonb, timestamptz) to service_role;
