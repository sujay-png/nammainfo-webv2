-- Migration: invoice number format
-- Date: 2026-12-15
--
-- New invoices are numbered NI-<financial year>-<month>-<serial>, e.g.
-- NI-2627-12-001 (GST allows at most 16 characters), instead of
-- ADINI-2627-12001. Run after
-- 20261215_gst_invoices_team_card_addon.sql. Invoices already issued keep
-- their number, and the serial carries on from them.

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
    'NI-' || v_period || '-' || lpad(v_serial::text, greatest(3, length(v_serial::text)), '0'),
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
