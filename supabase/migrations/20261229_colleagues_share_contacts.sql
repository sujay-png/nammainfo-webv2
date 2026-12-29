-- Colleagues can share their details with each other (29 Dec 2026)
--
-- submit_contact() refused everyone who belongs to the card's business, so a
-- team member who filled in "Share your details" on a colleague's card was
-- never saved. Now only your own card is refused. Just opening a colleague's
-- card still shares nothing: the web app doesn't send anything then.
--
-- Same as 20261223 otherwise. Run AFTER 20261223_global_phone_numbers.sql.
-- Safe to run twice.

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

  -- Nobody can share details with their own card.
  if v_me is not null and (
       (p_employee_id is null and v_me = p_owner_id)
       or exists (select 1 from employees where id = p_employee_id and user_id = v_me)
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
