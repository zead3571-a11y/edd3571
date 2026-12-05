-- Rollback for 20261205090000_eduflow_foundation_branches_rls.sql
-- Reverses all EDUFLOW Foundation tables, triggers, guard functions, and RLS helpers safely.

BEGIN;

DO $$
DECLARE
  tbl TEXT;
  all_tables TEXT[] := ARRAY[
    'activity_log', 'file_assets', 'point_entries', 'staff_payrolls', 'staff_attendance',
    'leads', 'inventory_transactions', 'inventory_items', 'student_sessions', 'student_accounts',
    'face_templates', 'consents', 'messages', 'assignment_submissions', 'assignments',
    'exam_attempts', 'online_exams', 'lessons', 'assessments', 'installment_plans',
    'cash_shifts', 'settlements', 'expenses', 'payments', 'invoices', 'discounts',
    'attendance_records', 'sessions', 'group_enrollments', 'groups', 'student_guardians',
    'students', 'guardians', 'teachers', 'rooms', 'users', 'saas_payments',
    'saas_subscriptions', 'center_settings', 'platform_settings', 'saas_plans',
    'branches', 'centers'
  ];
BEGIN
  FOREACH tbl IN ARRAY all_tables
  LOOP
    EXECUTE format('DROP TABLE IF EXISTS public.%I CASCADE;', tbl);
  END LOOP;
END;
$$;

DROP FUNCTION IF EXISTS public.prevent_unauthorized_membership_transfer() CASCADE;
DROP FUNCTION IF EXISTS public.validate_center_settings_branch() CASCADE;
DROP FUNCTION IF EXISTS public.protect_default_branch_integrity() CASCADE;
DROP FUNCTION IF EXISTS public.eduflow_guardian_owns_student(TEXT) CASCADE;
DROP FUNCTION IF EXISTS public.eduflow_teacher_owns_group(TEXT) CASCADE;
DROP FUNCTION IF EXISTS public.eduflow_is_center_admin() CASCADE;
DROP FUNCTION IF EXISTS public.eduflow_is_super_admin() CASCADE;
DROP FUNCTION IF EXISTS public.eduflow_current_role() CASCADE;
DROP FUNCTION IF EXISTS public.eduflow_current_center_id() CASCADE;
DROP FUNCTION IF EXISTS public.eduflow_current_user() CASCADE;
DROP FUNCTION IF EXISTS public.assign_default_branch_if_missing() CASCADE;
DROP FUNCTION IF EXISTS public.resolve_default_branch_id(TEXT) CASCADE;
DROP FUNCTION IF EXISTS public.auto_create_default_branch() CASCADE;

COMMIT;
