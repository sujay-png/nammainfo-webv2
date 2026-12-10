-- Test data for checking team member card status and the referral split.
-- TEST DATABASE ONLY (test-nammainfo). Never run on production.
-- All accounts use @example.test emails and share this test password:
--   Rv-n2X0mIlqwnqGsV9
-- Logins:
--   Admin:   review-admin@example.test    (/admin/login)
--   Partner: review-employee@example.test (/partner/login)  employee of "Review Test Co", partner
--   Partner: review-friend@example.test   (/partner/login)  referred by the employee
--   Partner: review-gita@example.test     (/partner/login)  referred by Farhan (third level)
-- Cleanup: run the block at the bottom of this file.

do $$
declare
  pw text := 'Rv-n2X0mIlqwnqGsV9';
  t0 timestamptz := now() - interval '40 days';
  admin_id uuid := gen_random_uuid(); co_id uuid := gen_random_uuid(); emp_user uuid := gen_random_uuid();
  friend_id uuid := gen_random_uuid(); b1 uuid := gen_random_uuid(); b2 uuid := gen_random_uuid();
  ids uuid[]; emails text[]; i int;
  e_asha uuid; e_ravi uuid; o1 uuid; o2 uuid; o3 uuid; j1 uuid; j2 uuid; j3 uuid;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  ids := array[admin_id, co_id, emp_user, friend_id, b1, b2];
  emails := array['review-admin@example.test','review-owner@example.test','review-employee@example.test',
                  'review-friend@example.test','review-buyer1@example.test','review-buyer2@example.test'];
  for i in 1..6 loop
    insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_user_meta_data, raw_app_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change_token_new, email_change, email_change_token_current, reauthentication_token, phone_change, phone_change_token)
    values (ids[i], '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', emails[i],
      extensions.crypt(pw, extensions.gen_salt('bf')), now(),
      '{}', '{"provider":"email","providers":["email"]}', now(), now(), '', '', '', '', '', '', '', '');
    insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
    values (gen_random_uuid(), ids[i], ids[i]::text, 'email',
      jsonb_build_object('sub', ids[i]::text, 'email', emails[i], 'email_verified', true), now(), now(), now());
  end loop;
  insert into public.profiles (id) select unnest(ids) on conflict (id) do nothing;
  update public.profiles p set email = u.email from auth.users u where u.id = p.id and p.id = any(ids);

  update public.profiles set is_admin = true, role = 'admin', owner_name = 'Review Admin' where id = admin_id;
  update public.profiles set business_name = 'Review Test Co', owner_name = 'Review Owner', subscription_plan = 'pro',
    is_member = true, status = 'active', subscription_started_at = t0, membership_expires_at = t0 + interval '1 year',
    purchased_id_count = 3, slug = 'review-test-co', username = 'review-test-co',
    card_process = jsonb_build_object('greetings_sent', jsonb_build_object('completed', true, 'updated_at', t0, 'updated_by_role', 'admin', 'updated_by_name', 'Review Admin'))
    where id = co_id;
  update public.profiles set owner_name = 'Asha Employee', is_partner = true, is_campaign_manager = true, affiliate_status = 'approved', subscription_plan = 'free' where id = emp_user;
  update public.profiles set owner_name = 'Farhan Friend', business_name = 'Farhan Traders', is_partner = true, is_campaign_manager = true, affiliate_status = 'approved',
    subscription_plan = 'pro', referred_by = emp_user where id = friend_id;
  update public.profiles set owner_name = 'Buyer One', business_name = 'Buyer One Stores', subscription_plan = 'pro', referred_by = emp_user where id = b1;
  update public.profiles set owner_name = 'Buyer Two', business_name = 'Buyer Two Works', subscription_plan = 'pro', referred_by = friend_id where id = b2;

  -- Team: Asha bought 30 min after the primary card (bundled), Ravi 30 days later (not bundled)
  insert into public.employees (owner_id, user_id, name, designation, slug, plan) values (co_id, emp_user, 'Asha Employee', 'Sales', 'review-asha', 'pro') returning id into e_asha;
  insert into public.employees (owner_id, name, designation, slug, plan) values (co_id, 'Ravi Later', 'Support', 'review-ravi', 'pro') returning id into e_ravi;
  insert into public.orders (profile_id, order_type, unit_price, total_amount, created_at) values (co_id, 'pro_initial', 1, 1, t0) returning id into o1;
  insert into public.orders (profile_id, order_type, unit_price, total_amount, created_at) values (co_id, 'team_addon', 1, 1, t0 + interval '30 minutes') returning id into o2;
  insert into public.orders (profile_id, order_type, unit_price, total_amount, created_at) values (co_id, 'team_addon', 1, 1, t0 + interval '30 days') returning id into o3;
  insert into public.fulfillment_jobs (profile_id, job_type, order_id, stage, created_at) values (co_id, 'pro_initial', o1, 'awaiting_customer', t0) returning id into j1;
  insert into public.fulfillment_jobs (profile_id, job_type, order_id, stage, created_at) values (co_id, 'team_addon', o2, 'awaiting_customer', t0 + interval '30 minutes') returning id into j2;
  insert into public.fulfillment_jobs (profile_id, job_type, order_id, stage, created_at) values (co_id, 'team_addon', o3, 'awaiting_customer', t0 + interval '30 days') returning id into j3;
  insert into public.fulfillment_job_items (job_id, profile_id, target_type, display_name, public_card_url, employee_id) values (j2, co_id, 'employee', 'Asha Employee', 'https://example.test/asha', e_asha);
  insert into public.fulfillment_job_items (job_id, profile_id, target_type, display_name, public_card_url, employee_id) values (j3, co_id, 'employee', 'Ravi Later', 'https://example.test/ravi', e_ravi);
  update public.employees set card_process = (select card_process from public.profiles where id = co_id) where id = e_asha;

  insert into public.staff_notifications (recipient_role, event_type, severity, title, message, entity_type, entity_id, profile_id)
  values ('admin', 'employee_card_submitted', 'action_required', 'Employee Card Ready: Review Test Co',
          'Review Test Co added/updated Ravi Later (Support) using Company Master Template.', 'employee', e_ravi, co_id);

  -- Referrals: Asha -> Farhan (1000), Asha -> Buyer One (500 coupon), Farhan -> Buyer Two (1000)
  insert into public.referrals (campaign_manager_id, referred_user_id, amount_pending, amount_converted, status, converted_at) values (emp_user, friend_id, 0, 1000, 'converted', now());
  insert into public.referrals (campaign_manager_id, referred_user_id, amount_pending, amount_converted, status, coupon_code, converted_at) values (emp_user, b1, 0, 500, 'converted', 'REVIEW500', now());
  insert into public.referrals (campaign_manager_id, referred_user_id, amount_pending, amount_converted, status, converted_at) values (friend_id, b2, 0, 1000, 'converted', now());
end $$;

-- Third level: Gita (partner, referred by Farhan) and her customer Buyer Three.
-- Buyer Three: Gita 500, Farhan 400, Asha 100, owner 0 (owner drops out).
do $$
declare
  pw text := 'Rv-n2X0mIlqwnqGsV9';
  gita uuid := gen_random_uuid(); b3 uuid := gen_random_uuid();
  farhan uuid := (select id from public.profiles where email = 'review-friend@example.test');
  ids uuid[]; emails text[]; i int;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  ids := array[gita, b3];
  emails := array['review-gita@example.test', 'review-buyer3@example.test'];
  for i in 1..2 loop
    insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_user_meta_data, raw_app_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change_token_new, email_change, email_change_token_current, reauthentication_token, phone_change, phone_change_token)
    values (ids[i], '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', emails[i],
      extensions.crypt(pw, extensions.gen_salt('bf')), now(),
      '{}', '{"provider":"email","providers":["email"]}', now(), now(), '', '', '', '', '', '', '', '');
    insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
    values (gen_random_uuid(), ids[i], ids[i]::text, 'email',
      jsonb_build_object('sub', ids[i]::text, 'email', emails[i], 'email_verified', true), now(), now(), now());
  end loop;
  insert into public.profiles (id) select unnest(ids) on conflict (id) do nothing;
  update public.profiles p set email = u.email from auth.users u where u.id = p.id and p.id = any(ids);
  update public.profiles set owner_name = 'Gita Partner', business_name = 'Gita Designs', is_partner = true, is_campaign_manager = true,
    affiliate_status = 'approved', subscription_plan = 'pro', referred_by = farhan where id = gita;
  update public.profiles set owner_name = 'Buyer Three', business_name = 'Buyer Three Mart', subscription_plan = 'pro', referred_by = gita where id = b3;
  insert into public.referrals (campaign_manager_id, referred_user_id, amount_pending, amount_converted, status, converted_at) values (farhan, gita, 0, 1000, 'converted', now());
  insert into public.referrals (campaign_manager_id, referred_user_id, amount_pending, amount_converted, status, converted_at) values (gita, b3, 0, 1000, 'converted', now());
end $$;

-- ===== Cleanup (run separately when done) =====
-- delete from public.staff_notifications where profile_id in (select id from public.profiles where email like 'review-%@example.test');
-- delete from auth.users where email like 'review-%@example.test';
