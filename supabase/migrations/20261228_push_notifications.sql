-- Migration: Push notifications
-- Date: 2026-12-28
--
--   1. push_subscriptions: the phones and computers a user allowed alerts on.
--      One row per browser. A browser belongs to whoever allowed it last.
--   2. user_notifications: the customer's in-app list (the bell on Home). Each
--      alert is saved here first, then pushed, so it is seen either way.
--   3. push_tap_limits: how often a card tap may alert its owner.
--
-- Devices and limits are server only (RLS on, no policies). Customers can read
-- their own notifications and mark them read, nothing else. Safe to run twice.

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_push_subscriptions_user_id on public.push_subscriptions (user_id);

alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;
grant all on public.push_subscriptions to service_role;

create table if not exists public.user_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('card_tap', 'plan')),
  title text not null,
  body text not null,
  url text not null,
  -- Set for alerts that must be created only once.
  dedupe_key text,
  pushed boolean not null default false,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, dedupe_key)
);

create index if not exists idx_user_notifications_user_created
  on public.user_notifications (user_id, created_at desc);

alter table public.user_notifications enable row level security;
revoke all on public.user_notifications from anon, authenticated;
grant all on public.user_notifications to service_role;
grant select on public.user_notifications to authenticated;
grant update (read_at) on public.user_notifications to authenticated;

drop policy if exists "Users read own notifications" on public.user_notifications;
create policy "Users read own notifications"
  on public.user_notifications for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "Users mark own notifications read" on public.user_notifications;
create policy "Users mark own notifications read"
  on public.user_notifications for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Card tap alerts: anyone can open a card, so each owner gets at most one
-- alert a minute and 50 a day (Indian time). claim_tap_alert() returns true
-- when an alert may be sent now, and counts it.
create table if not exists public.push_tap_limits (
  user_id uuid primary key references auth.users(id) on delete cascade,
  last_at timestamptz not null,
  day date not null,
  sent_today integer not null
);

alter table public.push_tap_limits enable row level security;
revoke all on public.push_tap_limits from anon, authenticated;
grant all on public.push_tap_limits to service_role;

create or replace function public.claim_tap_alert(p_user_id uuid)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  insert into public.push_tap_limits as l (user_id, last_at, day, sent_today)
  values (p_user_id, now(), v_today, 1)
  on conflict (user_id) do update
    set last_at = now(),
        day = v_today,
        sent_today = case when l.day = v_today then l.sent_today + 1 else 1 end
    where l.last_at <= now() - interval '1 minute'
      and (l.day <> v_today or l.sent_today < 50);
  return found;
end;
$$;

revoke all on function public.claim_tap_alert(uuid) from public, anon, authenticated;
grant execute on function public.claim_tap_alert(uuid) to service_role;
