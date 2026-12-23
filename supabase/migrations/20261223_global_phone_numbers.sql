-- Phone numbers from every country (23 Dec 2026)
--
-- Until now a number typed without a +code was always read as Indian, so a
-- visitor from abroad typing their local number ("7911 123456") was saved as
-- an Indian number, and a full international number with 10 digits
-- (Singapore +65 8123 4567, Norway, Denmark...) lost its country code.
--
-- The web app now always sends the full international number ("+44 7911
-- 123456"). This migration makes the database keep the +code whenever one is
-- given. Indian numbers keep their existing stored form (10 bare digits), so
-- existing contacts, duplicate matching and reports are unchanged.
--
--   normalize_phone('+44 7911 123456')  -> '+447911123456'
--   normalize_phone('+65 8123 4567')    -> '+6581234567'
--   normalize_phone('+91 98765 43210')  -> '9876543210'
--   normalize_phone('098765 43210')     -> '9876543210'   (no code: India, as before)
--   normalize_phone('0044 7911 123456') -> '+447911123456'

create or replace function public.normalize_phone(p text)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  s text := btrim(coalesce(p, ''));
  d text;
begin
  if s like '00%' then s := '+' || substr(s, 3); end if;
  d := regexp_replace(s, '[^0-9]', '', 'g');
  if s like '+%' then
    if length(d) = 12 and d like '91%' then return right(d, 10); end if;
    if length(d) between 7 and 15 then return '+' || d; end if;
    return null;
  end if;
  if length(d) = 12 and d like '91%' then d := right(d, 10);
  elsif length(d) = 11 and d like '0%' then d := right(d, 10);
  end if;
  if length(d) = 10 then return d; end if;
  if length(d) between 7 and 15 then return '+' || d; end if;
  return null;
end;
$$;

grant execute on function public.normalize_phone(text) to anon, authenticated;

-- submit_contact: same as 20261026, number read with normalize_phone().
create or replace function public.submit_contact(
  p_owner_id uuid,
  p_employee_id uuid,
  p_name text,
  p_phone text,
  p_email text,
  p_source text default 'card',
  p_card_front text default null,
  p_card_back text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := auth.uid();
  v_name text := left(btrim(coalesce(p_name, '')), 80);
  v_phone text := public.normalize_phone(p_phone);
  v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  v_front text;
  v_back text;
  v_ticket uuid;
  v_existing uuid;
begin
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then v_email := null; end if;

  if not exists (select 1 from profiles where id = p_owner_id) then return false; end if;
  if p_employee_id is not null
     and not exists (select 1 from employees where id = p_employee_id and owner_id = p_owner_id) then
    return false;
  end if;

  -- Card photos: only accepted if the server issued that upload for this card.
  if p_card_front is not null then
    select id, front_path, case when p_card_back = back_path then back_path end
      into v_ticket, v_front, v_back
    from card_upload_tickets
    where owner_id = p_owner_id
      and employee_id is not distinct from p_employee_id
      and front_path = p_card_front
      and not used
      and created_at > now() - interval '1 day'
    limit 1;
  end if;

  if v_name = '' and v_front is not null then v_name := 'Business card'; end if;
  if v_name = '' then return false; end if;
  if v_phone is null and v_email is null and v_front is null then return false; end if;

  -- Don't record the business's own people looking at their cards.
  if v_me is not null and (
       v_me = p_owner_id
       or exists (select 1 from employees where owner_id = p_owner_id and user_id = v_me)
     ) then
    return false;
  end if;

  -- Basic spam guard: at most 60 new contacts per business per 10 minutes.
  if (select count(*) from contacts
      where owner_id = p_owner_id and created_at > now() - interval '10 minutes') >= 60 then
    return false;
  end if;

  perform set_config('nammainfo.contact_write', 'on', true);
  if v_ticket is not null then
    update card_upload_tickets set used = true where id = v_ticket;
  end if;

  if v_phone is not null or v_email is not null then
    select id into v_existing
    from contacts
    where owner_id = p_owner_id
      and employee_id is not distinct from p_employee_id
      and ((v_phone is not null and phone = v_phone) or (v_email is not null and email = v_email))
    order by last_seen_at desc
    limit 1;
  end if;

  if v_existing is not null then
    update contacts
    set name = case when v_name = 'Business card' then name else v_name end,
        phone = coalesce(v_phone, phone),
        email = coalesce(v_email, email),
        card_front_path = coalesce(v_front, card_front_path),
        card_back_path = coalesce(v_back, card_back_path),
        visitor_user_id = coalesce(v_me, visitor_user_id),
        visits = visits + case when last_seen_at < now() - interval '1 hour' then 1 else 0 end,
        last_seen_at = now()
    where id = v_existing;
  else
    insert into contacts (owner_id, employee_id, name, phone, email, visitor_user_id, source, card_front_path, card_back_path)
    values (p_owner_id, p_employee_id, v_name, v_phone, v_email, v_me, left(coalesce(p_source, 'card'), 20), v_front, v_back);
  end if;
  return true;
end;
$$;

revoke all on function public.submit_contact(uuid, uuid, text, text, text, text, text, text) from public;
grant execute on function public.submit_contact(uuid, uuid, text, text, text, text, text, text) to anon, authenticated;

-- update_contact_fields: same as 20261201, number read with normalize_phone().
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
    c.phone := public.normalize_phone(p_patch->>'phone');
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
