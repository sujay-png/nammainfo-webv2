-- Fix profiles.purchased_id_count table default on Live DB (was 1 instead of 0,
-- which gave every newly registered account 1 free unassigned team card slot).
ALTER TABLE public.profiles
  ALTER COLUMN purchased_id_count SET DEFAULT 0;

-- Reset the phantom default slot on existing Free or Pro accounts that have not
-- added any employees, branches, or team_addon orders yet.
UPDATE public.profiles p
SET purchased_id_count = 0
WHERE p.subscription_plan IN ('free', 'pro')
  AND p.purchased_id_count = 1
  AND NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.owner_id = p.id)
  AND NOT EXISTS (SELECT 1 FROM public.branches b WHERE b.owner_id = p.id)
  AND NOT EXISTS (SELECT 1 FROM public.orders o WHERE o.profile_id = p.id AND o.order_type = 'team_addon');
