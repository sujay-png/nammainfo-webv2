-- =====================================================================
--  Namma Info: save a team member's own card (13 Dec 2026)
--  Run in the Supabase SQL Editor. Safe to run more than once.
--
--  Before: saved cards (connections) stored only the business
--  (connected_user_id), so tapping a team member's card saved the
--  owner's main card. Now a saved card can point at one team member:
--    employee_id NULL      = the business's main card
--    employee_id = <id>    = that team member's card
--  The same person can have both saved (they are two cards).
-- =====================================================================

-- 1. Column --------------------------------------------------------------
alter table public.connections
  add column if not exists employee_id uuid references public.employees(id) on delete cascade;

-- 2. One row per (user, business, team member or main card) ---------------
--    The old unique rule was (user_id, connected_user_id), which allows only
--    one card per business. Drop whatever unique rule exists and make the
--    new one (NULL employee = main card, compared as a fixed uuid).
do $$
declare r record;
begin
  for r in
    select conname from pg_constraint
    where conrelid = 'public.connections'::regclass and contype = 'u'
  loop
    execute format('alter table public.connections drop constraint %I', r.conname);
  end loop;
  for r in
    select i.relname as idx
    from pg_index x
    join pg_class i on i.oid = x.indexrelid
    where x.indrelid = 'public.connections'::regclass and x.indisunique and not x.indisprimary
  loop
    execute format('drop index if exists public.%I', r.idx);
  end loop;
end $$;

create unique index if not exists connections_user_card_uniq
  on public.connections (user_id, connected_user_id, (coalesce(employee_id, '00000000-0000-0000-0000-000000000000'::uuid)));
create index if not exists connections_employee_idx on public.connections (employee_id) where employee_id is not null;

-- 3. save_card(owner, team member?) ----------------------------------------
drop function if exists public.save_card(uuid);
create or replace function public.save_card(p_owner_id uuid, p_employee_id uuid default null)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := auth.uid();
begin
  if v_me is null or p_owner_id is null or v_me = p_owner_id then
    return false; -- signed out, or the owner looking at their own business
  end if;
  if not exists (select 1 from public.profiles where id = p_owner_id) then
    return false;
  end if;
  if p_employee_id is not null
     and not exists (select 1 from public.employees where id = p_employee_id and owner_id = p_owner_id) then
    return false; -- not a member of that business
  end if;
  -- The business's own team members don't save their own business's cards.
  if exists (select 1 from public.employees where owner_id = p_owner_id and user_id = v_me) then
    return false;
  end if;

  insert into public.connections (user_id, connected_user_id, employee_id)
  values (v_me, p_owner_id, p_employee_id)
  on conflict (user_id, connected_user_id, (coalesce(employee_id, '00000000-0000-0000-0000-000000000000'::uuid)))
  do update set created_at = now();
  return true;
end;
$$;

-- 4. unsave_card(owner, team member?) --------------------------------------
drop function if exists public.unsave_card(uuid);
create or replace function public.unsave_card(p_owner_id uuid, p_employee_id uuid default null)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.connections
  where user_id = auth.uid()
    and connected_user_id = p_owner_id
    and employee_id is not distinct from p_employee_id;
$$;

revoke all on function public.save_card(uuid, uuid) from public;
revoke all on function public.unsave_card(uuid, uuid) from public;
grant execute on function public.save_card(uuid, uuid) to authenticated;
grant execute on function public.unsave_card(uuid, uuid) to authenticated;

-- 5. Category of one saved card ---------------------------------------------
drop function if exists public.update_saved_card_category(uuid, text);
create or replace function public.update_saved_card_category(
  p_connected_user_id uuid,
  p_category text,
  p_employee_id uuid default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := auth.uid();
begin
  if v_me is null or p_connected_user_id is null then
    return false;
  end if;
  update public.connections
     set category = nullif(btrim(p_category), '')
   where user_id = v_me
     and connected_user_id = p_connected_user_id
     and employee_id is not distinct from p_employee_id;
  return true;
end;
$$;
grant execute on function public.update_saved_card_category(uuid, text, uuid) to authenticated;

-- 6. Cards saved by the owner's team (now with which card) ------------------
drop function if exists public.team_saved_cards();
create or replace function public.team_saved_cards()
returns table(employee_id uuid, employee_name text, connected_user_id uuid, saved_employee_id uuid,
              saved_at timestamptz, category text)
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  select e.id, e.name, c.connected_user_id, c.employee_id, c.created_at, coalesce(c.category, 'Saved')
  from public.employees e
  join public.connections c on c.user_id = e.user_id
  where e.owner_id = auth.uid() and e.user_id is not null
  order by c.created_at desc;
end;
$$;
grant execute on function public.team_saved_cards() to authenticated;

notify pgrst, 'reload schema';
