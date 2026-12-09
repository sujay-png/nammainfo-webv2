-- Action Required items: let staff mark an `action_required` notification as done.
-- Done items move from the "New" list to the "Done" list in the admin Action Required tab.

ALTER TABLE public.staff_notifications
  ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS resolved_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS resolved_by_name TEXT;

CREATE INDEX IF NOT EXISTS idx_staff_notifications_role_severity
  ON public.staff_notifications(recipient_role, severity, resolved_at, created_at DESC);
