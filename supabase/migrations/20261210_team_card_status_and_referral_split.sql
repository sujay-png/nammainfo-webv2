-- Migration: team member card status + multi-level referral earnings
-- Date: 2026-12-10
--
-- Part A. Each team member (employee) gets the same card status steps as the
-- company's primary card (employees.card_process). Team cards bought within
-- 1 hour of the primary card (or free trial start) count as bought together:
-- marking the primary card's status also marks theirs. Existing data is
-- backfilled the same way below.
--
-- Part B. Referral earnings are split down the referral chain:
--   50% to whoever referred the buyer, 40% to the person above them, 10% to
--   the next one up. An employee's "person above" is their owner, and the
--   chain stops at that owner. Only approved partners earn, except the owner
--   above an employee, who always earns. Non-partners are skipped. If the
--   chain has fewer than 3 earners, the unused share goes to the top earner.
--   The pool is whatever amount the referral earns (₹1,000 minus the coupon
--   discount for a purchase, ₹500 for a renewal), so it is split from the
--   amount_converted increase on public.referrals.
--   Earnings recorded before this migration stay with the original partner.

-- =========================================================================
-- Part A. Team member card status
-- =========================================================================

alter table public.employees
  add column if not exists card_process jsonb not null default '{}'::jsonb;

-- Team members whose card was bought within 1 hour of the company's primary card.
-- Purchase time of a card job = its order's created_at, or the job's own
-- created_at when it has no order (free trial, cards added without payment).
create or replace function public.bundled_team_employee_ids(p_profile_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  with job_times as (
    select j.id, j.job_type, coalesce(o.created_at, j.created_at) as bought_at
    from public.fulfillment_jobs j
    left join public.orders o on o.id = j.order_id
    where j.profile_id = p_profile_id
      and j.stage <> 'cancelled'
  ),
  primary_time as (
    select min(t) as t from (
      select bought_at as t from job_times where job_type in ('pro_initial', 'free_trial')
      union all
      select created_at as t from public.orders
      where profile_id = p_profile_id and order_type = 'pro_initial'
    ) s
  )
  select distinct i.employee_id
  from public.fulfillment_job_items i
  join job_times jt on jt.id = i.job_id
  cross join primary_time pt
  where i.profile_id = p_profile_id
    and i.employee_id is not null
    and pt.t is not null
    and abs(extract(epoch from (jt.bought_at - pt.t))) <= 3600;
$$;

revoke all on function public.bundled_team_employee_ids(uuid) from public, anon, authenticated;
grant execute on function public.bundled_team_employee_ids(uuid) to service_role;

-- Backfill: team members bought together with the primary card and with no
-- status of their own yet take the primary card's current status.
update public.employees e
set card_process = p.card_process
from public.profiles p
where e.owner_id = p.id
  and coalesce(e.card_process, '{}'::jsonb) = '{}'::jsonb
  and p.card_process is not null
  and p.card_process <> '{}'::jsonb
  and e.id in (select public.bundled_team_employee_ids(p.id));

-- =========================================================================
-- Part B. Multi-level referral earnings
-- =========================================================================

create table if not exists public.referral_earnings (
  id uuid primary key default gen_random_uuid(),
  referral_id uuid not null references public.referrals(id) on delete cascade,
  buyer_id uuid not null references public.profiles(id) on delete cascade,
  beneficiary_id uuid not null references public.profiles(id) on delete cascade,
  -- The person directly below the beneficiary in the chain: the buyer for
  -- level 1, otherwise the person the beneficiary referred (or their employee).
  via_user_id uuid references public.profiles(id) on delete set null,
  level smallint not null check (level between 1 and 3),
  share_percent numeric not null,
  amount numeric not null,
  source text not null default 'split' check (source in ('legacy', 'split')),
  created_at timestamptz not null default now()
);

create index if not exists idx_referral_earnings_beneficiary on public.referral_earnings (beneficiary_id, created_at desc);
create index if not exists idx_referral_earnings_referral on public.referral_earnings (referral_id);
create index if not exists idx_referral_earnings_via on public.referral_earnings (beneficiary_id, via_user_id);

alter table public.referral_earnings enable row level security;

drop policy if exists "Beneficiaries read own referral earnings" on public.referral_earnings;
create policy "Beneficiaries read own referral earnings"
  on public.referral_earnings for select
  to authenticated
  using (beneficiary_id = auth.uid() or public.is_admin());

create or replace function public.is_referral_partner(p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = p_id
      and (
        coalesce(is_partner, false)
        or coalesce(is_campaign_manager, false)
        or role in ('partner', 'campaign_manager')
      )
  );
$$;

-- Who earns for a referral made by p_referrer, with each person's share.
-- p_buyer is excluded from the chain (guards against loops); it may be null.
create or replace function public.referral_chain(p_referrer uuid, p_buyer uuid)
returns table (level int, beneficiary_id uuid, via_user_id uuid, share_percent numeric)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  shares numeric[] := array[50, 40, 10];
  earners uuid[] := '{}';
  vias uuid[] := '{}';
  visited uuid[] := '{}';
  cur uuid := p_referrer;
  below uuid := p_buyer;       -- person directly below cur in the chain
  reached_via_employee boolean := false;
  emp_owner uuid;
  next_id uuid;
  n int;
  i int;
  pct numeric;
begin
  while cur is not null and coalesce(array_length(earners, 1), 0) < 3 and coalesce(array_length(visited, 1), 0) < 25 loop
    exit when cur = p_buyer or cur = any(visited);
    visited := visited || cur;

    if reached_via_employee or public.is_referral_partner(cur) then
      earners := earners || cur;
      vias := vias || below;
    end if;

    -- The owner above an employee ends the chain.
    exit when reached_via_employee;

    emp_owner := null;
    select e.owner_id into emp_owner
    from public.employees e
    where e.user_id = cur and e.owner_id is not null and e.owner_id <> cur
    limit 1;

    if emp_owner is not null then
      next_id := emp_owner;
      reached_via_employee := true;
    else
      select p.referred_by into next_id from public.profiles p where p.id = cur;
      reached_via_employee := false;
    end if;

    below := cur;
    cur := next_id;
  end loop;

  n := coalesce(array_length(earners, 1), 0);
  for i in 1..n loop
    if i = n then
      pct := 0;
      for j in i..3 loop
        pct := pct + shares[j];
      end loop;
    else
      pct := shares[i];
    end if;
    level := i;
    beneficiary_id := earners[i];
    via_user_id := vias[i];
    share_percent := pct;
    return next;
  end loop;
end;
$$;

revoke all on function public.referral_chain(uuid, uuid) from public, anon, authenticated;
grant execute on function public.referral_chain(uuid, uuid) to service_role;

-- Backfill: earnings recorded so far stay with the partner who earned them.
insert into public.referral_earnings (referral_id, buyer_id, beneficiary_id, via_user_id, level, share_percent, amount, source, created_at)
select r.id, r.referred_user_id, r.campaign_manager_id, r.referred_user_id, 1, 100, r.amount_converted, 'legacy',
       coalesce(r.converted_at, r.updated_at, r.created_at)
from public.referrals r
where coalesce(r.amount_converted, 0) > 0
  and not exists (select 1 from public.referral_earnings x where x.referral_id = r.id);

-- Split every increase of a referral's earned amount down the chain.
create or replace function public.split_referral_earnings()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  delta numeric;
  remaining numeric;
  row_count int := 0;
  total_rows int;
  r record;
  part numeric;
begin
  delta := coalesce(new.amount_converted, 0) - case when tg_op = 'UPDATE' then coalesce(old.amount_converted, 0) else 0 end;
  if delta <= 0 then
    return new;
  end if;

  -- The split must never block the payment or admin action that raised the
  -- amount. Each attempt runs in its own sub-transaction: if the split fails,
  -- its partial rows are rolled back and the whole amount goes to the direct
  -- referrer (the old behaviour). If even that fails, the referral update
  -- still goes through and a warning is logged.
  begin
    select count(*) into total_rows from public.referral_chain(new.campaign_manager_id, new.referred_user_id);

    if total_rows = 0 then
      -- Referrer is no longer a partner and nobody above qualifies: keep the old behaviour.
      insert into public.referral_earnings (referral_id, buyer_id, beneficiary_id, via_user_id, level, share_percent, amount)
      values (new.id, new.referred_user_id, new.campaign_manager_id, new.referred_user_id, 1, 100, delta);
      return new;
    end if;

    remaining := delta;
    for r in select * from public.referral_chain(new.campaign_manager_id, new.referred_user_id) order by level loop
      row_count := row_count + 1;
      if row_count = total_rows then
        part := remaining;                       -- rounding remainder goes to the last earner
      else
        part := round(delta * r.share_percent / 100, 2);
        remaining := remaining - part;
      end if;
      insert into public.referral_earnings (referral_id, buyer_id, beneficiary_id, via_user_id, level, share_percent, amount)
      values (new.id, new.referred_user_id, r.beneficiary_id, r.via_user_id, r.level, r.share_percent, part);
    end loop;
  exception when others then
    raise warning 'split_referral_earnings: split failed for referral % (%), paying direct referrer', new.id, sqlerrm;
    begin
      insert into public.referral_earnings (referral_id, buyer_id, beneficiary_id, via_user_id, level, share_percent, amount)
      values (new.id, new.referred_user_id, new.campaign_manager_id, new.referred_user_id, 1, 100, delta);
    exception when others then
      raise warning 'split_referral_earnings: could not record earnings for referral % (%)', new.id, sqlerrm;
    end;
  end;

  return new;
end;
$$;

drop trigger if exists trg_split_referral_earnings on public.referrals;
create trigger trg_split_referral_earnings
  after insert or update of amount_converted on public.referrals
  for each row
  execute function public.split_referral_earnings();
