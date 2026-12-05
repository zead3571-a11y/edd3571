-- Rollback for supabase/seeds/hamed_elbailey_demo_seed.sql
-- Removes only the seeded demo center records for 'center-hamed-elbailey'.

BEGIN;

DELETE FROM public.invoices WHERE id IN ('inv-101', 'inv-102') AND center_id = 'center-hamed-elbailey';
DELETE FROM public.users WHERE center_id = 'center-hamed-elbailey' AND id IN (
  'u-hamed', 'u-salma', 'u-mostafa', 'u-mohamed', 'u-ahmed', 'u-fares',
  'u-mahmoud', 'u-faisal', 'u-mimi', 'u-ibrahim'
);
DELETE FROM public.student_guardians WHERE center_id = 'center-hamed-elbailey' AND id IN ('sg-1', 'sg-2');
DELETE FROM public.guardians WHERE center_id = 'center-hamed-elbailey' AND id IN ('g-mimi', 'g-ibrahim');
DELETE FROM public.students WHERE center_id = 'center-hamed-elbailey' AND id IN ('st-mahmoud', 'st-faisal');
DELETE FROM public.teachers WHERE center_id = 'center-hamed-elbailey' AND id IN ('t-mohamed', 't-ahmed', 't-fares');
DELETE FROM public.center_settings WHERE center_id = 'center-hamed-elbailey';
DELETE FROM public.branches WHERE center_id = 'center-hamed-elbailey';
DELETE FROM public.centers WHERE id = 'center-hamed-elbailey';

COMMIT;
