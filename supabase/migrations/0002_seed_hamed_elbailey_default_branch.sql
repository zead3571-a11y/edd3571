-- EDUFLOW Foundation Seed Migration: سنتر حامد البيلي + Default Branch
-- Idempotent, relies on auto_create_default_branch() trigger on public.centers, zero plaintext passwords.

BEGIN;

INSERT INTO public.saas_plans (id, name, monthly_price, yearly_price, max_students, max_users, trial_days, features, is_active)
VALUES
  ('basic', 'الباقة الأساسية', 499, 4990, 150, 5, 14, '{"studentPortal": false, "aiAssistant": false, "biometricFace": false}'::jsonb, true),
  ('pro', 'الباقة الاحترافية', 999, 9990, 600, 20, 14, '{"studentPortal": true, "aiAssistant": true, "biometricFace": true}'::jsonb, true),
  ('enterprise', 'باقة المؤسسات', 1999, 19990, 5000, 100, 30, '{"studentPortal": true, "aiAssistant": true, "biometricFace": true}'::jsonb, true)
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  monthly_price = EXCLUDED.monthly_price,
  yearly_price = EXCLUDED.yearly_price,
  features = EXCLUDED.features;

INSERT INTO public.platform_settings (id, product_name, default_trial_days, default_language, supported_languages, allow_self_onboarding)
VALUES ('global', 'EDUFLOW', 14, 'ar', ARRAY['ar', 'en'], true)
ON CONFLICT (id) DO NOTHING;

-- Center insert automatically triggers creation of 'center-hamed-elbailey:default' ('الفرع الرئيسي')
INSERT INTO public.centers (id, name, governorate, city, address, phone, stages, current_plan_id, status, owner_user_id, owner_name, owner_email)
VALUES (
  'center-hamed-elbailey',
  'سنتر حامد البيلي',
  'القاهرة',
  'القاهرة',
  '',
  '',
  ARRAY['الصف الأول الثانوي', 'الصف الثاني الثانوي', 'الصف الثالث الثانوي', 'الصف الأول الإعدادي', 'الصف الثاني الإعدادي', 'الصف الثالث الإعدادي'],
  'pro',
  'active',
  'u-hamed',
  'مسيو حامد البيلي',
  'hamed@hamed-elbailey.demo'
)
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  current_plan_id = EXCLUDED.current_plan_id;

INSERT INTO public.center_settings (center_id, default_branch_id, currency, student_portal_enabled, biometric_face_enabled, max_devices_per_student)
VALUES ('center-hamed-elbailey', 'center-hamed-elbailey:default', 'EGP', true, false, 2)
ON CONFLICT (center_id) DO NOTHING;

INSERT INTO public.teachers (id, center_id, branch_id, name, phone, subjects, compensation_type, per_session_amount, has_login_access, color)
VALUES
  ('t-mohamed', 'center-hamed-elbailey', 'center-hamed-elbailey:default', 'محمد عماد', '', ARRAY['مادة التخصص'], 'per_session', 200, true, '#0F766E'),
  ('t-ahmed', 'center-hamed-elbailey', 'center-hamed-elbailey:default', 'أحمد جاويش', '', ARRAY['مادة التخصص'], 'per_session', 200, true, '#1D4ED8'),
  ('t-fares', 'center-hamed-elbailey', 'center-hamed-elbailey:default', 'فارس أوسا', '', ARRAY['مادة التخصص'], 'per_session', 200, true, '#B45309')
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  per_session_amount = EXCLUDED.per_session_amount;

INSERT INTO public.students (id, center_id, branch_id, code, full_name, stage, phone, parent_name, parent_phone, monthly_fee, standing_discount, status, user_id)
VALUES
  ('st-mahmoud', 'center-hamed-elbailey', 'center-hamed-elbailey:default', 'S-000101', 'محمود ميمي', 'الصف الثالث الثانوي', '', 'ميمي البنا', '', 400, 0, 'active', 'u-mahmoud'),
  ('st-faisal', 'center-hamed-elbailey', 'center-hamed-elbailey:default', 'S-000102', 'فيصل إمام', 'الصف الثالث الثانوي', '', 'إبراهيم إمام', '', 400, 0, 'active', 'u-faisal')
ON CONFLICT (id) DO UPDATE SET
  full_name = EXCLUDED.full_name,
  parent_name = EXCLUDED.parent_name;

INSERT INTO public.guardians (id, center_id, branch_id, user_id, name, email, phone)
VALUES
  ('g-mimi', 'center-hamed-elbailey', 'center-hamed-elbailey:default', 'u-mimi', 'ميمي البنا', 'mimi@hamed-elbailey.demo', ''),
  ('g-ibrahim', 'center-hamed-elbailey', 'center-hamed-elbailey:default', 'u-ibrahim', 'إبراهيم إمام', 'ibrahim@hamed-elbailey.demo', '')
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  email = EXCLUDED.email;

INSERT INTO public.student_guardians (id, center_id, branch_id, student_id, guardian_id, guardian_user_id, relationship)
VALUES
  ('sg-1', 'center-hamed-elbailey', 'center-hamed-elbailey:default', 'st-mahmoud', 'g-mimi', 'u-mimi', 'ولي أمر'),
  ('sg-2', 'center-hamed-elbailey', 'center-hamed-elbailey:default', 'st-faisal', 'g-ibrahim', 'u-ibrahim', 'ولي أمر')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.users (id, center_id, branch_id, name, email, phone, role, status, teacher_id, student_id, guardian_id, password_salt, password_hash)
VALUES
  ('u-hamed', 'center-hamed-elbailey', 'center-hamed-elbailey:default', 'مسيو حامد البيلي', 'hamed@hamed-elbailey.demo', '', 'مالك', 'active', NULL, NULL, NULL, 'hamed-elbailey-salt-owner-u1', '1da82d7deb7c363f56f3acaf7d4b2e779e163b02c6397ef40f3e5ef3fac4e2b0'),
  ('u-salma', 'center-hamed-elbailey', 'center-hamed-elbailey:default', 'سلمى عمرو هيكل', 'salma@hamed-elbailey.demo', '', 'مدير', 'active', NULL, NULL, NULL, 'hamed-elbailey-salt-admin-u2', '266d6b12b6fcca65e20b926ed5fafcb430b737756920d2b94a620cacf361bac0'),
  ('u-mostafa', 'center-hamed-elbailey', 'center-hamed-elbailey:default', 'مصطفى الفقي', 'mostafa@hamed-elbailey.demo', '', 'محاسب', 'active', NULL, NULL, NULL, 'hamed-elbailey-salt-acc-u3', '2b8d455ce75a0727fc1ce15ce79c9efe8c69421c7b16d3a102adcc00eb1fabd7'),
  ('u-mohamed', 'center-hamed-elbailey', 'center-hamed-elbailey:default', 'محمد عماد', 'mohamed@hamed-elbailey.demo', '', 'مدرس', 'active', 't-mohamed', NULL, NULL, 'hamed-elbailey-salt-tch-mohamed', 'f348b8549ccbf751ca5ba41844571964d65007270653137aceafa7c01eab6422'),
  ('u-ahmed', 'center-hamed-elbailey', 'center-hamed-elbailey:default', 'أحمد جاويش', 'ahmed@hamed-elbailey.demo', '', 'مدرس', 'active', 't-ahmed', NULL, NULL, 'hamed-elbailey-salt-tch-ahmed', '3ea975d244518150381e575170e9013d9d8a563f31778365cda8cd514ef515d4'),
  ('u-fares', 'center-hamed-elbailey', 'center-hamed-elbailey:default', 'فارس أوسا', 'fares@hamed-elbailey.demo', '', 'مدرس', 'active', 't-fares', NULL, NULL, 'hamed-elbailey-salt-tch-fares', '3dc2da6380dbdb4e2e397608d5a04c72c37b7334eaa62c24fe0e35682b085331'),
  ('u-mahmoud', 'center-hamed-elbailey', 'center-hamed-elbailey:default', 'محمود ميمي', 'mahmoud@hamed-elbailey.demo', '', 'طالب', 'active', NULL, 'st-mahmoud', NULL, 'hamed-elbailey-salt-stu-mahmoud', 'a40c5d9a66cf8e31422294ab416c52322371d951f43145fe7b0bd0eaaab43129'),
  ('u-faisal', 'center-hamed-elbailey', 'center-hamed-elbailey:default', 'فيصل إمام', 'faisal@hamed-elbailey.demo', '', 'طالب', 'active', NULL, 'st-faisal', NULL, 'hamed-elbailey-salt-stu-faisal', 'f4b52a4e96c9cc84e3b8f9b25b4f50a828bcd21fa33e0735fc32a445c9bfa71c'),
  ('u-mimi', 'center-hamed-elbailey', 'center-hamed-elbailey:default', 'ميمي البنا', 'mimi@hamed-elbailey.demo', '', 'ولي أمر', 'active', NULL, NULL, 'g-mimi', 'hamed-elbailey-salt-par-mimi', '370e524acfad5353e561a77d4c35bb4a4cbc398fd9832c0fc8db053d0d4bebe5'),
  ('u-ibrahim', 'center-hamed-elbailey', 'center-hamed-elbailey:default', 'إبراهيم إمام', 'ibrahim@hamed-elbailey.demo', '', 'ولي أمر', 'active', NULL, NULL, 'g-ibrahim', 'hamed-elbailey-salt-par-ibrahim', '77b1dd812df7a3faf13e55795ff263fbd49076657137780f9ff34ec78566e6de')
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  email = EXCLUDED.email,
  role = EXCLUDED.role;

INSERT INTO public.invoices (id, center_id, branch_id, number, student_id, group_id, month, base_amount, discount_lines, net_amount, paid, due_date, status)
VALUES
  ('inv-101', 'center-hamed-elbailey', 'center-hamed-elbailey:default', 'INV-202611-101', 'st-mahmoud', 'general', '2026-11', 400, '[]'::jsonb, 400, 0, '2026-11-01', 'pending'),
  ('inv-102', 'center-hamed-elbailey', 'center-hamed-elbailey:default', 'INV-202611-102', 'st-faisal', 'general', '2026-11', 400, '[]'::jsonb, 400, 0, '2026-11-01', 'pending')
ON CONFLICT (id) DO NOTHING;

COMMIT;
