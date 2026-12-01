-- =====================================================================
--  Namma Info: team member and contact fixes (1 Dec 2026)
--  Run in the Supabase SQL Editor. Safe to run more than once.
--
--  1. contacts_guard: deleting a team member failed when they had
--     contacts. Removing the member sets contacts.employee_id to NULL,
--     and the guard refused any change to employee_id. Detaching (setting
--     it to NULL) is now allowed, and server code (service role) is
--     trusted, like the other guards.
--  2. employees_protect_billing: server code (payments, admin console,
--     card-spec) runs with the service role, where auth.uid() is NULL, so
--     it was treated as a customer and could be refused. It is trusted now.
--  3. update_contact_fields(): one safe way for the owner, or the team
--     member whose card it was, to change a contact's note, label, name,
--     phone or email. Team members could not save notes before (no
--     update permission on contacts).
--  4. rename_contact_label(): rename or remove a label on every contact
--     at once (Contacts → Labels → Edit).
--  5. profiles.contact_label_groups: the owner's label groups, e.g.
--     "BBB events" = Bbb - Ponda, Bbb - Hyderabad, BBB - Vijayavada.
-- =====================================================================

-- 1. contacts_guard ------------------------------------------------------
create or replace function public.contacts_guard()
returns trigger
language plpgsql
as $$
begin
  if coalesce(current_setting('nammainfo.contact_write', true), '') = 'on' then
    return new; -- submit_contact / update_contact_fields
  end if;
  if coalesce(auth.role(), '') = 'service_role' or current_user not in ('anon', 'authenticated') then
    return new; -- server code, SQL editor, foreign-key clean-up
  end if;
  if new.owner_id <> old.owner_id
     or (new.employee_id is distinct from old.employee_id and new.employee_id is not null)
     or new.visitor_user_id is distinct from old.visitor_user_id
     or new.card_front_path is distinct from old.card_front_path
     or new.card_back_path is distinct from old.card_back_path
     or new.created_at <> old.created_at then
    raise exception 'This part of a contact can''t be changed';
  end if;
  new.name := left(btrim(new.name), 80);
  if new.name = '' then new.name := old.name; end if;
  new.phone := nullif(left(regexp_replace(coalesce(new.phone, ''), '[^0-9+]', '', 'g'), 16), '');
  new.email := nullif(left(lower(btrim(coalesce(new.email, ''))), 120), '');
  new.category := left(btrim(new.category), 24);
  if new.category = '' then new.category := 'New'; end if;
  new.note := left(new.note, 500);
  return new;
end;
$$;

-- Cards in use (branches + team members). Also defined in 20261120; repeated
-- here (and tolerant of a missing branches table) so this file runs alone.
create or replace function public.secondary_cards_used(p_owner uuid)
returns integer
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  n integer;
  b integer := 0;
begin
  select count(*) into n from public.employees where owner_id = p_owner;
  if to_regclass('public.branches') is not null then
    execute 'select count(*) from public.branches where owner_id = $1' into b using p_owner;
  end if;
  return n + b;
end;
$$;

-- 2. employees_protect_billing: trust the server --------------------------
--    Same as 20261120_branch_card_slots.sql, plus the service-role line.
create or replace function public.employees_protect_billing()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_caller uuid := auth.uid();
  v_owner record;
  v_paid boolean;
  v_used integer;
  v_is_staff boolean;
begin
  -- Server code (service role): payments, admin console, card specs.
  if coalesce(auth.role(), '') = 'service_role' then
    return new;
  end if;

  select is_admin, role into v_owner from public.profiles where id = v_caller;
  v_is_staff := coalesce(v_owner.is_admin, false) or coalesce(v_owner.role, 'user') in ('admin', 'designer');

  if tg_op = 'UPDATE' then
    if v_is_staff then
      return new;
    end if;
    if new.owner_id <> old.owner_id
       or new.is_premium is distinct from old.is_premium
       or new.subscription_started_at is distinct from old.subscription_started_at
       or new.subscription_expires_at is distinct from old.subscription_expires_at
    then
      raise exception 'Customer cannot modify billing fields on an employee.' using errcode = '42501';
    end if;
    return new;
  end if;

  -- INSERT by the owner
  select subscription_plan, is_member, membership_expires_at,
         subscription_started_at, coalesce(purchased_id_count, 0) as slots
    into v_owner
  from public.profiles where id = new.owner_id;

  v_paid := coalesce(v_owner.is_member, false)
            or v_owner.subscription_plan in ('pro', 'trial', 'lifetime', 'starter', 'enterprise');

  v_used := public.secondary_cards_used(new.owner_id);

  if v_owner.subscription_plan = 'trial' then
    null;
  elsif v_is_staff then
    null;
  elsif not v_paid or v_used >= v_owner.slots then
    raise exception 'No free card slots. Buy more cards to add another team member or branch.'
      using errcode = 'P0001';
  end if;

  new.is_premium := true;
  new.status := 'active';
  new.subscription_started_at := coalesce(v_owner.subscription_started_at, now());
  new.subscription_expires_at := v_owner.membership_expires_at;
  return new;
end;
$$;

-- 3. update_contact_fields -------------------------------------------------
--    p_patch keys (all optional): note, category, name, phone, email.
--    Allowed for the business owner, or the team member whose card the
--    contact came from (with an active login). Returns the updated row.
create or replace function public.update_contact_fields(p_contact_id uuid, p_patch jsonb)
returns public.contacts
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := auth.uid();
  c public.contacts%rowtype;
  v_name text;
  v_digits text;
begin
  select * into c from public.contacts where id = p_contact_id;
  if not found then raise exception 'Contact not found'; end if;

  if v_me is null or (
    c.owner_id <> v_me
    and not exists (
      select 1 from public.employees e
      where e.id = c.employee_id and e.owner_id = c.owner_id
        and e.user_id = v_me and coalesce(e.login_enabled, true)
    )
  ) then
    raise exception 'You can''t change this contact';
  end if;

  if p_patch ? 'note' then
    c.note := left(nullif(btrim(coalesce(p_patch->>'note', '')), ''), 500);
  end if;
  if p_patch ? 'category' then
    c.category := coalesce(nullif(left(btrim(coalesce(p_patch->>'category', '')), 24), ''), 'New');
  end if;
  if p_patch ? 'name' then
    v_name := left(btrim(coalesce(p_patch->>'name', '')), 80);
    if v_name <> '' then c.name := v_name; end if;
  end if;
  if p_patch ? 'phone' then
    -- Same format as submit_contact(): "+91 98450 12345" -> 9845012345.
    v_digits := regexp_replace(coalesce(p_patch->>'phone', ''), '[^0-9]', '', 'g');
    if length(v_digits) = 12 and v_digits like '91%' then v_digits := right(v_digits, 10);
    elsif length(v_digits) = 11 and v_digits like '0%' then v_digits := right(v_digits, 10);
    end if;
    c.phone := case
      when length(v_digits) = 10 then v_digits
      when length(v_digits) between 7 and 15 then '+' || v_digits
      else null
    end;
  end if;
  if p_patch ? 'email' then
    c.email := nullif(left(lower(btrim(coalesce(p_patch->>'email', ''))), 120), '');
  end if;

  perform set_config('nammainfo.contact_write', 'on', true);
  update public.contacts
     set note = c.note, category = c.category, name = c.name, phone = c.phone, email = c.email
   where id = p_contact_id
  returning * into c;
  return c;
end;
$$;

grant execute on function public.update_contact_fields(uuid, jsonb) to authenticated;

-- 4. rename_contact_label ---------------------------------------------------
--    Renames a label on every contact the caller may manage (owner: the
--    whole business; team member: their own card's contacts).
--    p_new empty = remove the label (those contacts go back to "New").
--    Returns how many contacts changed.
create or replace function public.rename_contact_label(p_old text, p_new text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := auth.uid();
  v_new text := coalesce(nullif(left(btrim(coalesce(p_new, '')), 24), ''), 'New');
  v_count integer;
begin
  if v_me is null then raise exception 'Please sign in again'; end if;
  if btrim(coalesce(p_old, '')) = '' then return 0; end if;

  perform set_config('nammainfo.contact_write', 'on', true);
  update public.contacts c
     set category = v_new
   where c.category = p_old
     and (
       c.owner_id = v_me
       or exists (
         select 1 from public.employees e
         where e.id = c.employee_id and e.user_id = v_me and coalesce(e.login_enabled, true)
       )
     );
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

grant execute on function public.rename_contact_label(text, text) to authenticated;

-- 5. Label groups -----------------------------------------------------------
alter table public.profiles add column if not exists contact_label_groups jsonb not null default '[]'::jsonb;
alter table public.profiles drop constraint if exists profiles_contact_label_groups_shape;
alter table public.profiles add constraint profiles_contact_label_groups_shape
  check (jsonb_typeof(contact_label_groups) = 'array'
         and jsonb_array_length(contact_label_groups) <= 30
         and pg_column_size(contact_label_groups) <= 16384);

notify pgrst, 'reload schema';
