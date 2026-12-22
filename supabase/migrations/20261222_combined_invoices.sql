-- Migration: one invoice for several orders
-- Date: 2026-12-22
--
-- Orders paid together (e.g. the Pro plan, extra primary cards and team cards
-- bought on the same day) can share one tax invoice, created by an admin.
-- Run after 20261215_invoice_number_format.sql.
--
--   1. invoice_orders: every order of a combined invoice. The order is the
--      primary key, so an order still only ever has one invoice.
--      invoices.order_id holds the first of them.
--   2. next_invoice_number(): the numbering of issue_invoice(), shared.
--   3. issue_invoice() returns the combined invoice an order already has.
--   4. issue_combined_invoice() creates one.

-- 1. Orders of combined invoices (server only, admins and owners may read)
create table if not exists public.invoice_orders (
  order_id uuid primary key references public.orders(id) on delete cascade,
  invoice_id uuid not null references public.invoices(id) on delete cascade
);

create index if not exists idx_invoice_orders_invoice_id on public.invoice_orders (invoice_id);

alter table public.invoice_orders enable row level security;
revoke all on public.invoice_orders from anon, authenticated;
grant all on public.invoice_orders to service_role;
grant select on public.invoice_orders to authenticated;

drop policy if exists "Owners and admins read invoice orders" on public.invoice_orders;
create policy "Owners and admins read invoice orders"
  on public.invoice_orders for select
  to authenticated
  using (
    exists (
      select 1 from public.invoices i
      where i.id = invoice_id and (i.profile_id = auth.uid() or public.is_admin())
    )
  );

-- 2. Next number, NI-<financial year>-<month>-<serial>. Call inside the
--    transaction that saves the invoice, so numbers have no gaps.
create or replace function public.next_invoice_number(p_issued_at timestamptz)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_local timestamp := p_issued_at at time zone 'Asia/Kolkata';
  v_start_year integer;
  v_period text;
  v_serial integer;
begin
  v_start_year := extract(year from v_local)::integer
                  - case when extract(month from v_local) < 4 then 1 else 0 end;
  v_period := lpad((v_start_year % 100)::text, 2, '0')
              || lpad(((v_start_year + 1) % 100)::text, 2, '0')
              || '-' || to_char(v_local, 'MM');

  insert into public.invoice_counters as c (period, last_serial)
  values (v_period, 1)
  on conflict (period) do update set last_serial = c.last_serial + 1
  returning last_serial into v_serial;

  return 'NI-' || v_period || '-' || lpad(v_serial::text, greatest(3, length(v_serial::text)), '0');
end;
$$;

revoke all on function public.next_invoice_number(timestamptz) from public, anon, authenticated;
grant execute on function public.next_invoice_number(timestamptz) to service_role;

-- 3. One order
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
begin
  -- Checkout and the Razorpay webhook can arrive together for one order.
  perform pg_advisory_xact_lock(hashtext('issue_invoice:' || p_order_id::text));

  select * into v_invoice from public.invoices where order_id = p_order_id;
  if found then
    return v_invoice;
  end if;
  select i.* into v_invoice
    from public.invoices i
    join public.invoice_orders io on io.invoice_id = i.id
   where io.order_id = p_order_id;
  if found then
    return v_invoice;
  end if;

  insert into public.invoices (
    invoice_number, order_id, profile_id, issued_at,
    taxable_amount, cgst, sgst, igst, total_amount, data, email_to, auto_email
  )
  values (
    public.next_invoice_number(p_issued_at),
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

-- 4. Several orders. Fails if any of them already has an invoice.
create or replace function public.issue_combined_invoice(
  p_order_ids uuid[],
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
  v_order_id uuid;
  v_first uuid := p_order_ids[1];
begin
  if coalesce(array_length(p_order_ids, 1), 0) < 2 then
    raise exception 'A combined invoice needs at least two orders';
  end if;

  -- Same locks as issue_invoice, taken in a fixed order.
  for v_order_id in select distinct unnest(p_order_ids) order by 1 loop
    perform pg_advisory_xact_lock(hashtext('issue_invoice:' || v_order_id::text));
  end loop;

  if exists (select 1 from public.invoices where order_id = any(p_order_ids))
     or exists (select 1 from public.invoice_orders where order_id = any(p_order_ids)) then
    raise exception 'One of these orders already has an invoice';
  end if;

  insert into public.invoices (
    invoice_number, order_id, profile_id, issued_at,
    taxable_amount, cgst, sgst, igst, total_amount, data, email_to, auto_email
  )
  values (
    public.next_invoice_number(p_issued_at),
    v_first, p_profile_id, p_issued_at,
    (v_quote ->> 'taxable')::numeric,
    (v_quote ->> 'cgst')::numeric,
    (v_quote ->> 'sgst')::numeric,
    (v_quote ->> 'igst')::numeric,
    (v_quote ->> 'total')::numeric,
    p_data,
    nullif(p_data -> 'buyer' ->> 'email', ''),
    coalesce((p_data ->> 'autoEmail')::boolean, false)
  )
  returning * into v_invoice;

  insert into public.invoice_orders (order_id, invoice_id)
  select distinct unnest(p_order_ids), v_invoice.id;

  return v_invoice;
end;
$$;

revoke all on function public.issue_combined_invoice(uuid[], uuid, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.issue_combined_invoice(uuid[], uuid, jsonb, timestamptz) to service_role;
