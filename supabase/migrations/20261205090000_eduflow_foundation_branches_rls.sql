-- EDUFLOW Phase 1 Foundation Migration (Supabase PostgreSQL + Branches + Hardened RLS)
-- Timestamped for Supabase CLI (`supabase db push --remote`).
-- Contains ONLY schema, triggers, security functions, and RLS policies (NO demo seed data).
-- Architectural & Security Guarantees:
-- 1. Multi-tenant isolation anchored on `center_id` across all tenant tables (never substituted by `branch_id`).
-- 2. Every center automatically receives a default branch (`الفرع الرئيسي`) via AFTER INSERT trigger.
-- 3. Every branch-scoped record resolves & verifies `branch_id` belongs to the exact same `center_id`.
-- 4. Users cannot transfer between centers (`center_id`) or escalate to `مدير المنصة` without super-admin authority.
-- 5. All SECURITY DEFINER functions pin `SET search_path = pg_catalog, public`.
-- 6. `activity_log` is strictly append-only; `payments` is INSERT-only for `ريسبشن`.

BEGIN;

-- ============================================================================
-- 1. TENANTS (CENTERS) & BRANCHES
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.centers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  governorate TEXT NOT NULL DEFAULT 'القاهرة',
  city TEXT NOT NULL DEFAULT 'القاهرة',
  address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  stages TEXT[] NOT NULL DEFAULT '{}',
  current_plan_id TEXT NOT NULL DEFAULT 'pro',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'trial', 'suspended', 'disabled')),
  owner_user_id TEXT NULL,
  owner_name TEXT NULL,
  owner_email TEXT NULL,
  trial_ends_at TIMESTAMPTZ NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.branches (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'الفرع الرئيسي',
  is_default BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_branches_one_default_per_center
  ON public.branches (center_id)
  WHERE is_default = true;

CREATE INDEX IF NOT EXISTS idx_branches_center_id
  ON public.branches (center_id);

CREATE OR REPLACE FUNCTION public.auto_create_default_branch()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  INSERT INTO public.branches (id, center_id, name, is_default, status, address, phone)
  VALUES (
    NEW.id || ':default',
    NEW.id,
    'الفرع الرئيسي',
    true,
    'active',
    COALESCE(NEW.address, ''),
    COALESCE(NEW.phone, '')
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.auto_create_default_branch() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_centers_auto_default_branch ON public.centers;
CREATE TRIGGER trg_centers_auto_default_branch
  AFTER INSERT ON public.centers
  FOR EACH ROW
  EXECUTE FUNCTION public.auto_create_default_branch();

CREATE OR REPLACE FUNCTION public.protect_default_branch_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.is_default AND EXISTS (SELECT 1 FROM public.centers c WHERE c.id = OLD.center_id) THEN
      RAISE EXCEPTION 'Cannot delete active default branch % for center %', OLD.id, OLD.center_id;
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.center_id IS DISTINCT FROM OLD.center_id THEN
      RAISE EXCEPTION 'Cannot move branch % across centers', OLD.id;
    END IF;
    IF OLD.is_default AND NOT NEW.is_default THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.branches b
        WHERE b.center_id = OLD.center_id AND b.id <> OLD.id AND b.is_default = true
      ) THEN
        RAISE EXCEPTION 'Center % must retain at least one default branch', OLD.center_id;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_default_branch_integrity() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_branches_default_guard ON public.branches;
CREATE TRIGGER trg_branches_default_guard
  BEFORE UPDATE OR DELETE ON public.branches
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_default_branch_integrity();

CREATE OR REPLACE FUNCTION public.resolve_default_branch_id(p_center_id TEXT)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT id
  FROM public.branches
  WHERE center_id = p_center_id AND is_default = true
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.resolve_default_branch_id(TEXT) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.assign_default_branch_if_missing()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.branch_id IS NULL OR NEW.branch_id = '' THEN
    NEW.branch_id := public.resolve_default_branch_id(NEW.center_id);
  END IF;
  IF NEW.branch_id IS NULL THEN
    RAISE EXCEPTION 'Missing default branch for center_id=%', NEW.center_id;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.branches b
    WHERE b.id = NEW.branch_id AND b.center_id = NEW.center_id
  ) THEN
    RAISE EXCEPTION 'Branch % does not belong to center %', NEW.branch_id, NEW.center_id;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.assign_default_branch_if_missing() FROM PUBLIC;

-- ============================================================================
-- 2. PLATFORM & CENTER SETTINGS + SAAS BILLING
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.saas_plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  monthly_price NUMERIC(10,2) NOT NULL DEFAULT 0,
  yearly_price NUMERIC(10,2) NOT NULL DEFAULT 0,
  max_students INT NOT NULL DEFAULT 100,
  max_users INT NOT NULL DEFAULT 10,
  trial_days INT NOT NULL DEFAULT 14,
  features JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.platform_settings (
  id TEXT PRIMARY KEY DEFAULT 'global',
  product_name TEXT NOT NULL DEFAULT 'EDUFLOW',
  default_trial_days INT NOT NULL DEFAULT 14,
  default_language TEXT NOT NULL DEFAULT 'ar',
  supported_languages TEXT[] NOT NULL DEFAULT ARRAY['ar', 'en'],
  support_phone TEXT NOT NULL DEFAULT '',
  support_email TEXT NOT NULL DEFAULT '',
  allow_self_onboarding BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.center_settings (
  center_id TEXT PRIMARY KEY REFERENCES public.centers(id) ON DELETE CASCADE,
  default_branch_id TEXT NULL REFERENCES public.branches(id) ON DELETE SET NULL,
  currency TEXT NOT NULL DEFAULT 'EGP',
  student_portal_enabled BOOLEAN NOT NULL DEFAULT true,
  biometric_face_enabled BOOLEAN NOT NULL DEFAULT false,
  max_devices_per_student INT NOT NULL DEFAULT 2,
  settings_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.validate_center_settings_branch()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.default_branch_id IS NULL THEN
    NEW.default_branch_id := public.resolve_default_branch_id(NEW.center_id);
  END IF;
  IF NEW.default_branch_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.branches b
    WHERE b.id = NEW.default_branch_id AND b.center_id = NEW.center_id
  ) THEN
    RAISE EXCEPTION 'default_branch_id % does not belong to center %', NEW.default_branch_id, NEW.center_id;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.validate_center_settings_branch() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_center_settings_branch_guard ON public.center_settings;
CREATE TRIGGER trg_center_settings_branch_guard
  BEFORE INSERT OR UPDATE ON public.center_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_center_settings_branch();

CREATE TABLE IF NOT EXISTS public.saas_subscriptions (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL REFERENCES public.saas_plans(id),
  billing_cycle TEXT NOT NULL CHECK (billing_cycle IN ('monthly', 'yearly')),
  status TEXT NOT NULL CHECK (status IN ('active', 'trial', 'past_due', 'cancelled', 'expired')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  current_period_end TIMESTAMPTZ NOT NULL,
  trial_ends_at TIMESTAMPTZ NULL,
  amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  auto_renew BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS public.saas_payments (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  subscription_id TEXT NULL REFERENCES public.saas_subscriptions(id) ON DELETE SET NULL,
  amount NUMERIC(10,2) NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('paid', 'pending', 'failed', 'refunded')),
  paid_at TIMESTAMPTZ NULL,
  reference TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 3. USERS, GUARDIANS, TEACHERS & STUDENTS
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.users (
  id TEXT PRIMARY KEY,
  auth_uid UUID UNIQUE NULL,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NULL REFERENCES public.branches(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('مدير المنصة', 'مالك', 'مدير', 'محاسب', 'ريسبشن', 'مدرس', 'ولي أمر', 'طالب')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'invited', 'disabled')),
  teacher_id TEXT NULL,
  student_id TEXT NULL,
  guardian_id TEXT NULL,
  password_salt TEXT NULL,
  password_hash TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (center_id, email)
);

CREATE TABLE IF NOT EXISTS public.rooms (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  capacity INT NOT NULL DEFAULT 40
);

CREATE TABLE IF NOT EXISTS public.teachers (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  subjects TEXT[] NOT NULL DEFAULT '{}',
  compensation_type TEXT NOT NULL CHECK (compensation_type IN ('percent', 'rent', 'per_session')),
  center_percent NUMERIC(5,2) NULL,
  rent_amount NUMERIC(10,2) NULL,
  rent_mode TEXT NULL CHECK (rent_mode IN ('monthly', 'per_session')),
  per_session_amount NUMERIC(10,2) NULL,
  has_login_access BOOLEAN NOT NULL DEFAULT false,
  color TEXT NOT NULL DEFAULT '#0F766E'
);

CREATE TABLE IF NOT EXISTS public.guardians (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  user_id TEXT NULL,
  name TEXT NOT NULL,
  email TEXT NULL,
  phone TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.students (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  user_id TEXT NULL,
  code TEXT NOT NULL,
  full_name TEXT NOT NULL,
  stage TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  parent_name TEXT NOT NULL DEFAULT '',
  parent_phone TEXT NOT NULL DEFAULT '',
  monthly_fee NUMERIC(10,2) NOT NULL DEFAULT 400,
  standing_discount NUMERIC(10,2) NOT NULL DEFAULT 0,
  monthly_fee_override NUMERIC(10,2) NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  qr_token TEXT NULL,
  qr_token_hash TEXT NULL,
  qr_generated_at TIMESTAMPTZ NULL,
  photo_asset_id TEXT NULL,
  notes JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (center_id, code)
);

CREATE TABLE IF NOT EXISTS public.student_guardians (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  student_id TEXT NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  guardian_id TEXT NOT NULL REFERENCES public.guardians(id) ON DELETE CASCADE,
  guardian_user_id TEXT NULL,
  relationship TEXT NOT NULL DEFAULT 'ولي أمر',
  UNIQUE (student_id, guardian_id)
);

-- ============================================================================
-- 4. GROUPS, SESSIONS & ATTENDANCE
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.groups (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  subject TEXT NOT NULL,
  teacher_id TEXT NOT NULL REFERENCES public.teachers(id) ON DELETE RESTRICT,
  stage TEXT NOT NULL,
  days TEXT[] NOT NULL DEFAULT '{}',
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  room_id TEXT NULL REFERENCES public.rooms(id) ON DELETE SET NULL,
  room_name TEXT NOT NULL DEFAULT '',
  capacity INT NOT NULL DEFAULT 30,
  monthly_price NUMERIC(10,2) NOT NULL DEFAULT 400,
  start_date DATE NOT NULL DEFAULT CURRENT_DATE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'full', 'paused'))
);

CREATE TABLE IF NOT EXISTS public.group_enrollments (
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  group_id TEXT NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  enrolled_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, student_id)
);

CREATE TABLE IF NOT EXISTS public.sessions (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  group_id TEXT NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  teacher_id TEXT NULL REFERENCES public.teachers(id) ON DELETE SET NULL,
  date DATE NOT NULL,
  type TEXT NOT NULL DEFAULT 'regular' CHECK (type IN ('regular', 'makeup')),
  original_session_id TEXT NULL REFERENCES public.sessions(id) ON DELETE SET NULL,
  time_label TEXT NOT NULL DEFAULT '',
  room_id TEXT NULL REFERENCES public.rooms(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'upcoming' CHECK (status IN ('recorded', 'pending', 'upcoming', 'cancelled')),
  saved_at TIMESTAMPTZ NULL
);

CREATE TABLE IF NOT EXISTS public.attendance_records (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  session_id TEXT NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('present', 'late', 'absent', 'unrecorded')),
  method TEXT NOT NULL DEFAULT 'manual' CHECK (method IN ('manual', 'qr', 'face')),
  confidence NUMERIC(5,4) NULL,
  marked_by TEXT NULL REFERENCES public.users(id) ON DELETE SET NULL,
  marked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  note TEXT NULL,
  compensated_by TEXT NULL REFERENCES public.sessions(id) ON DELETE SET NULL,
  UNIQUE (session_id, student_id)
);

-- ============================================================================
-- 5. FINANCE, DISCOUNTS, INVOICES, PAYMENTS, EXPENSES, SETTLEMENTS & SHIFTS
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.discounts (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  student_id TEXT NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  invoice_id TEXT NULL,
  title TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('fixed', 'percent')),
  value NUMERIC(10,2) NOT NULL,
  amount NUMERIC(10,2) NOT NULL,
  created_by TEXT NULL REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.invoices (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  number TEXT NOT NULL,
  student_id TEXT NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  group_id TEXT NULL,
  month TEXT NOT NULL,
  base_amount NUMERIC(10,2) NOT NULL,
  discount_lines JSONB NOT NULL DEFAULT '[]'::jsonb,
  net_amount NUMERIC(10,2) NOT NULL,
  paid NUMERIC(10,2) NOT NULL DEFAULT 0,
  due_date DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('paid', 'partial', 'pending', 'overdue')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (center_id, number)
);

CREATE TABLE IF NOT EXISTS public.payments (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  receipt_number TEXT NOT NULL,
  invoice_id TEXT NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  group_id TEXT NULL,
  amount NUMERIC(10,2) NOT NULL CHECK (amount > 0),
  remaining_after NUMERIC(10,2) NOT NULL DEFAULT 0,
  method TEXT NOT NULL,
  date DATE NOT NULL,
  recorded_by TEXT NULL REFERENCES public.users(id) ON DELETE SET NULL,
  note TEXT NULL,
  UNIQUE (center_id, receipt_number)
);

CREATE TABLE IF NOT EXISTS public.expenses (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  date DATE NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  amount NUMERIC(10,2) NOT NULL CHECK (amount > 0),
  added_by TEXT NULL REFERENCES public.users(id) ON DELETE SET NULL,
  attachment_name TEXT NULL
);

CREATE TABLE IF NOT EXISTS public.settlements (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  teacher_id TEXT NOT NULL REFERENCES public.teachers(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  gross_revenue NUMERIC(10,2) NOT NULL DEFAULT 0,
  teacher_share NUMERIC(10,2) NOT NULL DEFAULT 0,
  center_share NUMERIC(10,2) NOT NULL DEFAULT 0,
  amount_paid NUMERIC(10,2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('pending', 'settled')),
  settled_at TIMESTAMPTZ NULL,
  settled_by TEXT NULL REFERENCES public.users(id) ON DELETE SET NULL,
  note TEXT NULL
);

CREATE TABLE IF NOT EXISTS public.cash_shifts (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  opened_by TEXT NULL REFERENCES public.users(id) ON DELETE SET NULL,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ NULL,
  opening_balance NUMERIC(10,2) NOT NULL DEFAULT 0,
  closing_balance NUMERIC(10,2) NULL,
  expected_balance NUMERIC(10,2) NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS public.installment_plans (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  student_id TEXT NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  total_amount NUMERIC(10,2) NOT NULL,
  installments JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 6. ASSESSMENTS, PORTAL, LEARNING, OPERATIONS & AUDIT LOG
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.assessments (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  type TEXT NOT NULL,
  group_id TEXT NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  max_score NUMERIC(6,2) NOT NULL,
  status TEXT NOT NULL DEFAULT 'published',
  grades JSONB NOT NULL DEFAULT '[]'::jsonb
);

CREATE TABLE IF NOT EXISTS public.lessons (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  group_id TEXT NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  teacher_id TEXT NULL REFERENCES public.teachers(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  video_url TEXT NOT NULL DEFAULT '',
  attachment_asset_id TEXT NULL,
  is_published BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.online_exams (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  group_id TEXT NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  duration_minutes INT NOT NULL DEFAULT 30,
  opens_at TIMESTAMPTZ NULL,
  closes_at TIMESTAMPTZ NULL,
  questions JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_published BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.exam_attempts (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  exam_id TEXT NOT NULL REFERENCES public.online_exams(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  score NUMERIC(6,2) NULL,
  max_score NUMERIC(6,2) NULL,
  answers JSONB NOT NULL DEFAULT '{}'::jsonb,
  submitted_at TIMESTAMPTZ NULL
);

CREATE TABLE IF NOT EXISTS public.assignments (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  group_id TEXT NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  due_date TIMESTAMPTZ NULL,
  max_score NUMERIC(6,2) NOT NULL DEFAULT 10,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.assignment_submissions (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  assignment_id TEXT NOT NULL REFERENCES public.assignments(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  file_asset_id TEXT NULL,
  notes TEXT NOT NULL DEFAULT '',
  score NUMERIC(6,2) NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.messages (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  student_id TEXT NULL REFERENCES public.students(id) ON DELETE SET NULL,
  recipient_name TEXT NOT NULL,
  recipient_phone TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'whatsapp',
  template_id TEXT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'sent', 'failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ NULL
);

CREATE TABLE IF NOT EXISTS public.consents (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  student_id TEXT NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  parent_phone TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL CHECK (type IN ('biometric_face', 'messaging')),
  granted BOOLEAN NOT NULL,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ NULL,
  captured_by TEXT NULL REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS public.face_templates (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  student_id TEXT NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  descriptor_encrypted TEXT NOT NULL,
  enrolled_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  enrolled_by TEXT NULL REFERENCES public.users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleted'))
);

CREATE TABLE IF NOT EXISTS public.student_accounts (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  student_id TEXT NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  code_salt TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  pin_salt TEXT NULL,
  pin_hash TEXT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  failed_attempts INT NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ NULL,
  last_login_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (student_id)
);

CREATE TABLE IF NOT EXISTS public.student_sessions (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  student_id TEXT NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  device_label TEXT NOT NULL DEFAULT '',
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at BIGINT NOT NULL,
  revoked_at TIMESTAMPTZ NULL
);

CREATE TABLE IF NOT EXISTS public.inventory_items (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'مذكرات',
  unit_price NUMERIC(10,2) NOT NULL DEFAULT 0,
  quantity INT NOT NULL DEFAULT 0,
  min_stock INT NOT NULL DEFAULT 5
);

CREATE TABLE IF NOT EXISTS public.inventory_transactions (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  item_id TEXT NOT NULL REFERENCES public.inventory_items(id) ON DELETE CASCADE,
  student_id TEXT NULL REFERENCES public.students(id) ON DELETE SET NULL,
  type TEXT NOT NULL CHECK (type IN ('in', 'out', 'sale')),
  quantity INT NOT NULL,
  total_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.leads (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  student_name TEXT NOT NULL,
  parent_phone TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'new',
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.staff_attendance (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'present',
  check_in_at TIMESTAMPTZ NULL,
  check_out_at TIMESTAMPTZ NULL
);

CREATE TABLE IF NOT EXISTS public.staff_payrolls (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  base_salary NUMERIC(10,2) NOT NULL DEFAULT 0,
  bonuses NUMERIC(10,2) NOT NULL DEFAULT 0,
  deductions NUMERIC(10,2) NOT NULL DEFAULT 0,
  net_salary NUMERIC(10,2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid')),
  paid_at TIMESTAMPTZ NULL
);

CREATE TABLE IF NOT EXISTS public.point_entries (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  student_id TEXT NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  points INT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  awarded_by TEXT NULL REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.file_assets (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  student_id TEXT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  bucket TEXT NOT NULL DEFAULT 'student-files',
  storage_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  size_bytes BIGINT NOT NULL DEFAULT 0,
  category TEXT NOT NULL DEFAULT 'document',
  uploaded_by TEXT NULL REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.activity_log (
  id TEXT PRIMARY KEY,
  center_id TEXT NOT NULL REFERENCES public.centers(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  actor_id TEXT NULL,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  resource TEXT NOT NULL,
  resource_id TEXT NULL,
  summary TEXT NOT NULL,
  before_data JSONB NULL,
  after_data JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 7. DEFAULT BRANCH TRIGGERS FOR ALL BRANCH-SCOPED TABLES
-- ============================================================================

DO $$
DECLARE
  tbl TEXT;
  branch_tables TEXT[] := ARRAY[
    'users', 'rooms', 'teachers', 'guardians', 'student_guardians', 'students', 'groups',
    'group_enrollments', 'sessions', 'attendance_records', 'discounts', 'invoices',
    'payments', 'expenses', 'settlements', 'cash_shifts', 'installment_plans',
    'assessments', 'lessons', 'online_exams', 'exam_attempts', 'assignments',
    'assignment_submissions', 'messages', 'consents', 'face_templates',
    'student_accounts', 'student_sessions', 'inventory_items', 'inventory_transactions',
    'leads', 'staff_attendance', 'staff_payrolls', 'point_entries', 'file_assets',
    'activity_log'
  ];
BEGIN
  FOREACH tbl IN ARRAY branch_tables
  LOOP
    EXECUTE format('CREATE INDEX IF NOT EXISTS idx_%I_center_branch ON public.%I (center_id, branch_id);', tbl, tbl);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_default_branch ON public.%I;', tbl, tbl);
    EXECUTE format(
      'CREATE TRIGGER trg_%I_default_branch BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.assign_default_branch_if_missing();',
      tbl, tbl
    );
  END LOOP;
END;
$$;

-- ============================================================================
-- 8. AUTHENTICATION, MEMBERSHIP GUARD & RLS HELPER FUNCTIONS
-- ============================================================================

CREATE OR REPLACE FUNCTION public.eduflow_current_user()
RETURNS public.users
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT *
  FROM public.users
  WHERE auth_uid = auth.uid() AND status = 'active'
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.eduflow_current_center_id()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT center_id FROM public.eduflow_current_user();
$$;

CREATE OR REPLACE FUNCTION public.eduflow_current_role()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT role FROM public.eduflow_current_user();
$$;

CREATE OR REPLACE FUNCTION public.eduflow_is_super_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT COALESCE((SELECT role = 'مدير المنصة' FROM public.eduflow_current_user()), false);
$$;

CREATE OR REPLACE FUNCTION public.eduflow_is_center_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT COALESCE((SELECT role IN ('مالك', 'مدير') FROM public.eduflow_current_user()), false);
$$;

CREATE OR REPLACE FUNCTION public.eduflow_teacher_owns_group(p_group_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.groups g
    JOIN public.users u ON u.auth_uid = auth.uid() AND u.status = 'active'
    WHERE g.id = p_group_id
      AND g.center_id = u.center_id
      AND g.teacher_id = u.teacher_id
  );
$$;

CREATE OR REPLACE FUNCTION public.eduflow_guardian_owns_student(p_student_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.student_guardians sg
    JOIN public.users u ON u.auth_uid = auth.uid() AND u.status = 'active'
    WHERE sg.student_id = p_student_id
      AND sg.center_id = u.center_id
      AND (sg.guardian_user_id = u.id OR sg.guardian_id = u.guardian_id)
  );
$$;

GRANT EXECUTE ON FUNCTION
  public.eduflow_current_user(),
  public.eduflow_current_center_id(),
  public.eduflow_current_role(),
  public.eduflow_is_super_admin(),
  public.eduflow_is_center_admin(),
  public.eduflow_teacher_owns_group(TEXT),
  public.eduflow_guardian_owns_student(TEXT)
TO authenticated, anon;

CREATE OR REPLACE FUNCTION public.prevent_unauthorized_membership_transfer()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.eduflow_is_super_admin() THEN
    IF NEW.role = 'مدير المنصة' THEN
      RAISE EXCEPTION 'Only super admin can assign platform super admin role';
    END IF;
    IF TG_OP = 'UPDATE' THEN
      IF NEW.center_id IS DISTINCT FROM OLD.center_id THEN
        RAISE EXCEPTION 'Unauthorized cross-center user transfer blocked';
      END IF;
      IF OLD.auth_uid IS NOT NULL AND NEW.auth_uid IS DISTINCT FROM OLD.auth_uid THEN
        RAISE EXCEPTION 'Cannot reassign auth_uid without super admin privileges';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_unauthorized_membership_transfer() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_users_membership_guard ON public.users;
CREATE TRIGGER trg_users_membership_guard
  BEFORE INSERT OR UPDATE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_unauthorized_membership_transfer();

-- ============================================================================
-- 9. ENABLE ROW LEVEL SECURITY (RLS) ON ALL TABLES
-- ============================================================================

DO $$
DECLARE
  tbl TEXT;
  all_tables TEXT[] := ARRAY[
    'centers', 'branches', 'saas_plans', 'platform_settings', 'center_settings',
    'saas_subscriptions', 'saas_payments', 'users', 'rooms', 'teachers',
    'guardians', 'student_guardians', 'students', 'groups', 'group_enrollments',
    'sessions', 'attendance_records', 'discounts', 'invoices', 'payments',
    'expenses', 'settlements', 'cash_shifts', 'installment_plans', 'assessments',
    'lessons', 'online_exams', 'exam_attempts', 'assignments', 'assignment_submissions',
    'messages', 'consents', 'face_templates', 'student_accounts', 'student_sessions',
    'inventory_items', 'inventory_transactions', 'leads', 'staff_attendance',
    'staff_payrolls', 'point_entries', 'file_assets', 'activity_log'
  ];
BEGIN
  FOREACH tbl IN ARRAY all_tables
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', tbl);
  END LOOP;
END;
$$;

-- ============================================================================
-- 10. STRICT ROLE & TENANT ISOLATION POLICIES
-- ============================================================================

-- CENTERS
DROP POLICY IF EXISTS centers_select ON public.centers;
CREATE POLICY centers_select ON public.centers
  FOR SELECT USING (
    public.eduflow_is_super_admin() OR id = public.eduflow_current_center_id()
  );

DROP POLICY IF EXISTS centers_manage ON public.centers;
CREATE POLICY centers_manage ON public.centers
  FOR ALL USING (
    public.eduflow_is_super_admin()
    OR (id = public.eduflow_current_center_id() AND public.eduflow_current_role() = 'مالك')
  )
  WITH CHECK (
    public.eduflow_is_super_admin()
    OR (id = public.eduflow_current_center_id() AND public.eduflow_current_role() = 'مالك')
  );

-- BRANCHES (center_id always primary boundary)
DROP POLICY IF EXISTS branches_select ON public.branches;
CREATE POLICY branches_select ON public.branches
  FOR SELECT USING (
    public.eduflow_is_super_admin() OR center_id = public.eduflow_current_center_id()
  );

DROP POLICY IF EXISTS branches_manage ON public.branches;
CREATE POLICY branches_manage ON public.branches
  FOR ALL USING (
    public.eduflow_is_super_admin()
    OR (center_id = public.eduflow_current_center_id() AND public.eduflow_is_center_admin())
  )
  WITH CHECK (
    public.eduflow_is_super_admin()
    OR (center_id = public.eduflow_current_center_id() AND public.eduflow_is_center_admin())
  );

-- CENTER SETTINGS
DROP POLICY IF EXISTS center_settings_select ON public.center_settings;
CREATE POLICY center_settings_select ON public.center_settings
  FOR SELECT USING (
    public.eduflow_is_super_admin() OR center_id = public.eduflow_current_center_id()
  );

DROP POLICY IF EXISTS center_settings_manage ON public.center_settings;
CREATE POLICY center_settings_manage ON public.center_settings
  FOR ALL USING (
    public.eduflow_is_super_admin()
    OR (center_id = public.eduflow_current_center_id() AND public.eduflow_is_center_admin())
  )
  WITH CHECK (
    public.eduflow_is_super_admin()
    OR (center_id = public.eduflow_current_center_id() AND public.eduflow_is_center_admin())
  );

-- SAAS PLANS, SUBSCRIPTIONS, PAYMENTS & PLATFORM SETTINGS
DROP POLICY IF EXISTS saas_plans_select ON public.saas_plans;
CREATE POLICY saas_plans_select ON public.saas_plans
  FOR SELECT USING (is_active = true OR public.eduflow_is_super_admin());

DROP POLICY IF EXISTS saas_plans_super_admin ON public.saas_plans;
CREATE POLICY saas_plans_super_admin ON public.saas_plans
  FOR ALL USING (public.eduflow_is_super_admin())
  WITH CHECK (public.eduflow_is_super_admin());

DROP POLICY IF EXISTS platform_settings_select ON public.platform_settings;
CREATE POLICY platform_settings_select ON public.platform_settings
  FOR SELECT USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS platform_settings_super_admin ON public.platform_settings;
CREATE POLICY platform_settings_super_admin ON public.platform_settings
  FOR ALL USING (public.eduflow_is_super_admin())
  WITH CHECK (public.eduflow_is_super_admin());

DROP POLICY IF EXISTS saas_subscriptions_select ON public.saas_subscriptions;
CREATE POLICY saas_subscriptions_select ON public.saas_subscriptions
  FOR SELECT USING (
    public.eduflow_is_super_admin()
    OR (center_id = public.eduflow_current_center_id() AND public.eduflow_current_role() IN ('مالك', 'مدير'))
  );

DROP POLICY IF EXISTS saas_subscriptions_super_admin ON public.saas_subscriptions;
CREATE POLICY saas_subscriptions_super_admin ON public.saas_subscriptions
  FOR ALL USING (public.eduflow_is_super_admin())
  WITH CHECK (public.eduflow_is_super_admin());

DROP POLICY IF EXISTS saas_payments_select ON public.saas_payments;
CREATE POLICY saas_payments_select ON public.saas_payments
  FOR SELECT USING (
    public.eduflow_is_super_admin()
    OR (center_id = public.eduflow_current_center_id() AND public.eduflow_current_role() IN ('مالك', 'مدير'))
  );

DROP POLICY IF EXISTS saas_payments_super_admin ON public.saas_payments;
CREATE POLICY saas_payments_super_admin ON public.saas_payments
  FOR ALL USING (public.eduflow_is_super_admin())
  WITH CHECK (public.eduflow_is_super_admin());

-- USERS (strict center boundary + no non-super-admin escalation to مدير المنصة)
DROP POLICY IF EXISTS users_select ON public.users;
CREATE POLICY users_select ON public.users
  FOR SELECT USING (
    public.eduflow_is_super_admin()
    OR auth_uid = auth.uid()
    OR (center_id = public.eduflow_current_center_id() AND public.eduflow_is_center_admin())
  );

DROP POLICY IF EXISTS users_manage ON public.users;
CREATE POLICY users_manage ON public.users
  FOR ALL USING (
    public.eduflow_is_super_admin()
    OR (
      center_id = public.eduflow_current_center_id()
      AND role <> 'مدير المنصة'
      AND (
        public.eduflow_current_role() = 'مالك'
        OR (public.eduflow_current_role() = 'مدير' AND role <> 'مالك')
      )
    )
  )
  WITH CHECK (
    public.eduflow_is_super_admin()
    OR (
      center_id = public.eduflow_current_center_id()
      AND role <> 'مدير المنصة'
      AND (
        public.eduflow_current_role() = 'مالك'
        OR (public.eduflow_current_role() = 'مدير' AND role <> 'مالك')
      )
    )
  );

-- STUDENTS (Receptionist can INSERT/UPDATE, only Owner/Admin can DELETE)
DROP POLICY IF EXISTS students_select ON public.students;
CREATE POLICY students_select ON public.students
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب', 'ريسبشن')
      OR (
        public.eduflow_current_role() = 'مدرس'
        AND EXISTS (
          SELECT 1 FROM public.group_enrollments ge
          WHERE ge.student_id = students.id
            AND ge.center_id = students.center_id
            AND public.eduflow_teacher_owns_group(ge.group_id)
        )
      )
      OR (public.eduflow_current_role() = 'ولي أمر' AND public.eduflow_guardian_owns_student(students.id))
      OR (public.eduflow_current_role() = 'طالب' AND id = (SELECT student_id FROM public.eduflow_current_user()))
    )
  );

DROP POLICY IF EXISTS students_write ON public.students;
DROP POLICY IF EXISTS students_insert ON public.students;
CREATE POLICY students_insert ON public.students
  FOR INSERT WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
  );

DROP POLICY IF EXISTS students_update ON public.students;
CREATE POLICY students_update ON public.students
  FOR UPDATE USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
  );

DROP POLICY IF EXISTS students_delete ON public.students;
CREATE POLICY students_delete ON public.students
  FOR DELETE USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_is_center_admin()
  );

-- GUARDIANS & STUDENT_GUARDIANS (Receptionist INSERT/UPDATE only; Admin/Owner DELETE)
DROP POLICY IF EXISTS guardians_select ON public.guardians;
CREATE POLICY guardians_select ON public.guardians
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب', 'ريسبشن')
      OR (public.eduflow_current_role() = 'ولي أمر' AND id = (SELECT guardian_id FROM public.eduflow_current_user()))
    )
  );

DROP POLICY IF EXISTS guardians_write ON public.guardians;
DROP POLICY IF EXISTS guardians_insert ON public.guardians;
CREATE POLICY guardians_insert ON public.guardians
  FOR INSERT WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
  );

DROP POLICY IF EXISTS guardians_update ON public.guardians;
CREATE POLICY guardians_update ON public.guardians
  FOR UPDATE USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
  );

DROP POLICY IF EXISTS guardians_delete ON public.guardians;
CREATE POLICY guardians_delete ON public.guardians
  FOR DELETE USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_is_center_admin()
  );

DROP POLICY IF EXISTS student_guardians_select ON public.student_guardians;
CREATE POLICY student_guardians_select ON public.student_guardians
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب', 'ريسبشن')
      OR (public.eduflow_current_role() = 'ولي أمر' AND public.eduflow_guardian_owns_student(student_id))
    )
  );

DROP POLICY IF EXISTS student_guardians_write ON public.student_guardians;
DROP POLICY IF EXISTS student_guardians_insert ON public.student_guardians;
CREATE POLICY student_guardians_insert ON public.student_guardians
  FOR INSERT WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
  );

DROP POLICY IF EXISTS student_guardians_delete ON public.student_guardians;
CREATE POLICY student_guardians_delete ON public.student_guardians
  FOR DELETE USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_is_center_admin()
  );

-- ROOMS & TEACHERS
DROP POLICY IF EXISTS rooms_select ON public.rooms;
CREATE POLICY rooms_select ON public.rooms
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب', 'ريسبشن', 'مدرس')
  );

DROP POLICY IF EXISTS rooms_write ON public.rooms;
CREATE POLICY rooms_write ON public.rooms
  FOR ALL USING (
    center_id = public.eduflow_current_center_id() AND public.eduflow_is_center_admin()
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id() AND public.eduflow_is_center_admin()
  );

DROP POLICY IF EXISTS teachers_select ON public.teachers;
CREATE POLICY teachers_select ON public.teachers
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب', 'ريسبشن')
      OR (public.eduflow_current_role() = 'مدرس' AND id = (SELECT teacher_id FROM public.eduflow_current_user()))
    )
  );

DROP POLICY IF EXISTS teachers_write ON public.teachers;
CREATE POLICY teachers_write ON public.teachers
  FOR ALL USING (
    center_id = public.eduflow_current_center_id() AND public.eduflow_is_center_admin()
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id() AND public.eduflow_is_center_admin()
  );

-- GROUPS & ENROLLMENTS
DROP POLICY IF EXISTS groups_select ON public.groups;
CREATE POLICY groups_select ON public.groups
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب', 'ريسبشن')
      OR (public.eduflow_current_role() = 'مدرس' AND teacher_id = (SELECT teacher_id FROM public.eduflow_current_user()))
      OR (
        public.eduflow_current_role() = 'طالب'
        AND EXISTS (
          SELECT 1 FROM public.group_enrollments ge
          WHERE ge.group_id = groups.id
            AND ge.student_id = (SELECT student_id FROM public.eduflow_current_user())
        )
      )
      OR (
        public.eduflow_current_role() = 'ولي أمر'
        AND EXISTS (
          SELECT 1 FROM public.group_enrollments ge
          WHERE ge.group_id = groups.id
            AND public.eduflow_guardian_owns_student(ge.student_id)
        )
      )
    )
  );

DROP POLICY IF EXISTS groups_write ON public.groups;
CREATE POLICY groups_write ON public.groups
  FOR ALL USING (
    center_id = public.eduflow_current_center_id() AND public.eduflow_is_center_admin()
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id() AND public.eduflow_is_center_admin()
  );

DROP POLICY IF EXISTS group_enrollments_select ON public.group_enrollments;
CREATE POLICY group_enrollments_select ON public.group_enrollments
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب', 'ريسبشن')
      OR (public.eduflow_current_role() = 'مدرس' AND public.eduflow_teacher_owns_group(group_id))
      OR (public.eduflow_current_role() = 'طالب' AND student_id = (SELECT student_id FROM public.eduflow_current_user()))
      OR (public.eduflow_current_role() = 'ولي أمر' AND public.eduflow_guardian_owns_student(student_id))
    )
  );

DROP POLICY IF EXISTS group_enrollments_write ON public.group_enrollments;
CREATE POLICY group_enrollments_write ON public.group_enrollments
  FOR ALL USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
  );

-- SESSIONS & ATTENDANCE RECORDS
DROP POLICY IF EXISTS sessions_select ON public.sessions;
CREATE POLICY sessions_select ON public.sessions
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب', 'ريسبشن')
      OR (public.eduflow_current_role() = 'مدرس' AND public.eduflow_teacher_owns_group(group_id))
      OR (
        public.eduflow_current_role() IN ('طالب', 'ولي أمر')
        AND EXISTS (
          SELECT 1 FROM public.group_enrollments ge
          WHERE ge.group_id = sessions.group_id
            AND (
              (public.eduflow_current_role() = 'طالب' AND ge.student_id = (SELECT student_id FROM public.eduflow_current_user()))
              OR (public.eduflow_current_role() = 'ولي أمر' AND public.eduflow_guardian_owns_student(ge.student_id))
            )
        )
      )
    )
  );

DROP POLICY IF EXISTS sessions_write ON public.sessions;
DROP POLICY IF EXISTS sessions_insert_update ON public.sessions;
CREATE POLICY sessions_insert_update ON public.sessions
  FOR INSERT WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
      OR (public.eduflow_current_role() = 'مدرس' AND public.eduflow_teacher_owns_group(group_id))
    )
  );

DROP POLICY IF EXISTS sessions_update ON public.sessions;
CREATE POLICY sessions_update ON public.sessions
  FOR UPDATE USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
      OR (public.eduflow_current_role() = 'مدرس' AND public.eduflow_teacher_owns_group(group_id))
    )
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
      OR (public.eduflow_current_role() = 'مدرس' AND public.eduflow_teacher_owns_group(group_id))
    )
  );

DROP POLICY IF EXISTS sessions_delete ON public.sessions;
CREATE POLICY sessions_delete ON public.sessions
  FOR DELETE USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_is_center_admin()
  );

DROP POLICY IF EXISTS attendance_select ON public.attendance_records;
CREATE POLICY attendance_select ON public.attendance_records
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب', 'ريسبشن')
      OR (
        public.eduflow_current_role() = 'مدرس'
        AND EXISTS (
          SELECT 1 FROM public.sessions s
          WHERE s.id = attendance_records.session_id
            AND public.eduflow_teacher_owns_group(s.group_id)
        )
      )
      OR (public.eduflow_current_role() = 'طالب' AND student_id = (SELECT student_id FROM public.eduflow_current_user()))
      OR (public.eduflow_current_role() = 'ولي أمر' AND public.eduflow_guardian_owns_student(student_id))
    )
  );

DROP POLICY IF EXISTS attendance_write ON public.attendance_records;
DROP POLICY IF EXISTS attendance_insert ON public.attendance_records;
CREATE POLICY attendance_insert ON public.attendance_records
  FOR INSERT WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
      OR (
        public.eduflow_current_role() = 'مدرس'
        AND EXISTS (
          SELECT 1 FROM public.sessions s
          WHERE s.id = attendance_records.session_id
            AND public.eduflow_teacher_owns_group(s.group_id)
        )
      )
    )
  );

DROP POLICY IF EXISTS attendance_update ON public.attendance_records;
CREATE POLICY attendance_update ON public.attendance_records
  FOR UPDATE USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
      OR (
        public.eduflow_current_role() = 'مدرس'
        AND EXISTS (
          SELECT 1 FROM public.sessions s
          WHERE s.id = attendance_records.session_id
            AND public.eduflow_teacher_owns_group(s.group_id)
        )
      )
    )
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
      OR (
        public.eduflow_current_role() = 'مدرس'
        AND EXISTS (
          SELECT 1 FROM public.sessions s
          WHERE s.id = attendance_records.session_id
            AND public.eduflow_teacher_owns_group(s.group_id)
        )
      )
    )
  );

DROP POLICY IF EXISTS attendance_delete ON public.attendance_records;
CREATE POLICY attendance_delete ON public.attendance_records
  FOR DELETE USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_is_center_admin()
  );

-- INVOICES (Admin, Accountant write; Receptionist SELECT only; Parent/Student read own)
DROP POLICY IF EXISTS invoices_select ON public.invoices;
CREATE POLICY invoices_select ON public.invoices
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب', 'ريسبشن')
      OR (public.eduflow_current_role() = 'طالب' AND student_id = (SELECT student_id FROM public.eduflow_current_user()))
      OR (public.eduflow_current_role() = 'ولي أمر' AND public.eduflow_guardian_owns_student(student_id))
    )
  );

DROP POLICY IF EXISTS invoices_write ON public.invoices;
CREATE POLICY invoices_write ON public.invoices
  FOR ALL USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب')
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب')
  );

-- PAYMENTS (Receptionist can INSERT only, CANNOT UPDATE or DELETE)
DROP POLICY IF EXISTS payments_select ON public.payments;
CREATE POLICY payments_select ON public.payments
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب', 'ريسبشن')
      OR (public.eduflow_current_role() = 'ولي أمر' AND public.eduflow_guardian_owns_student(student_id))
    )
  );

DROP POLICY IF EXISTS payments_insert ON public.payments;
CREATE POLICY payments_insert ON public.payments
  FOR INSERT WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب', 'ريسبشن')
  );

DROP POLICY IF EXISTS payments_update_delete ON public.payments;
CREATE POLICY payments_update_delete ON public.payments
  FOR UPDATE USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب')
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب')
  );

DROP POLICY IF EXISTS payments_delete ON public.payments;
CREATE POLICY payments_delete ON public.payments
  FOR DELETE USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب')
  );

-- DISCOUNTS, EXPENSES, CASH_SHIFTS, INSTALLMENTS (Restricted to Owner/Admin/Accountant)
DROP POLICY IF EXISTS discounts_policy ON public.discounts;
CREATE POLICY discounts_policy ON public.discounts
  FOR ALL USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب')
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب')
  );

DROP POLICY IF EXISTS expenses_policy ON public.expenses;
CREATE POLICY expenses_policy ON public.expenses
  FOR ALL USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب')
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب')
  );

DROP POLICY IF EXISTS cash_shifts_policy ON public.cash_shifts;
CREATE POLICY cash_shifts_policy ON public.cash_shifts
  FOR ALL USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب')
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب')
  );

DROP POLICY IF EXISTS installments_select ON public.installment_plans;
CREATE POLICY installments_select ON public.installment_plans
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب')
      OR (public.eduflow_current_role() = 'ولي أمر' AND public.eduflow_guardian_owns_student(student_id))
    )
  );

DROP POLICY IF EXISTS installments_write ON public.installment_plans;
CREATE POLICY installments_write ON public.installment_plans
  FOR ALL USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب')
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب')
  );

-- SETTLEMENTS (Teachers view ONLY their own settlements)
DROP POLICY IF EXISTS settlements_select ON public.settlements;
CREATE POLICY settlements_select ON public.settlements
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب')
      OR (public.eduflow_current_role() = 'مدرس' AND teacher_id = (SELECT teacher_id FROM public.eduflow_current_user()))
    )
  );

DROP POLICY IF EXISTS settlements_write ON public.settlements;
CREATE POLICY settlements_write ON public.settlements
  FOR ALL USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب')
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب')
  );

-- ASSESSMENTS
DROP POLICY IF EXISTS assessments_select ON public.assessments;
CREATE POLICY assessments_select ON public.assessments
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب', 'ريسبشن')
      OR (public.eduflow_current_role() = 'مدرس' AND public.eduflow_teacher_owns_group(group_id))
      OR (
        public.eduflow_current_role() IN ('طالب', 'ولي أمر')
        AND EXISTS (
          SELECT 1 FROM public.group_enrollments ge
          WHERE ge.group_id = assessments.group_id
            AND (
              (public.eduflow_current_role() = 'طالب' AND ge.student_id = (SELECT student_id FROM public.eduflow_current_user()))
              OR (public.eduflow_current_role() = 'ولي أمر' AND public.eduflow_guardian_owns_student(ge.student_id))
            )
        )
      )
    )
  );

DROP POLICY IF EXISTS assessments_write ON public.assessments;
CREATE POLICY assessments_write ON public.assessments
  FOR ALL USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير')
      OR (public.eduflow_current_role() = 'مدرس' AND public.eduflow_teacher_owns_group(group_id))
    )
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير')
      OR (public.eduflow_current_role() = 'مدرس' AND public.eduflow_teacher_owns_group(group_id))
    )
  );

-- MESSAGES, CONSENTS, FACE TEMPLATES, PORTAL ACCOUNTS, LESSONS, EXAMS, ASSIGNMENTS, INVENTORY, LEADS, PAYROLL, FILES
DROP POLICY IF EXISTS messages_policy ON public.messages;
CREATE POLICY messages_policy ON public.messages
  FOR ALL USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب', 'ريسبشن')
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب', 'ريسبشن')
  );

DROP POLICY IF EXISTS consents_policy ON public.consents;
DROP POLICY IF EXISTS consents_select ON public.consents;
CREATE POLICY consents_select ON public.consents
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
      OR (public.eduflow_current_role() = 'ولي أمر' AND public.eduflow_guardian_owns_student(student_id))
    )
  );

DROP POLICY IF EXISTS consents_insert_update ON public.consents;
CREATE POLICY consents_insert_update ON public.consents
  FOR INSERT WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
  );

DROP POLICY IF EXISTS consents_update ON public.consents;
CREATE POLICY consents_update ON public.consents
  FOR UPDATE USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
  );

DROP POLICY IF EXISTS face_templates_policy ON public.face_templates;
CREATE POLICY face_templates_policy ON public.face_templates
  FOR ALL USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير')
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير')
  );

DROP POLICY IF EXISTS student_accounts_policy ON public.student_accounts;
CREATE POLICY student_accounts_policy ON public.student_accounts
  FOR ALL USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
  );

DROP POLICY IF EXISTS student_sessions_select ON public.student_sessions;
CREATE POLICY student_sessions_select ON public.student_sessions
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
      OR (public.eduflow_current_role() = 'طالب' AND student_id = (SELECT student_id FROM public.eduflow_current_user()))
    )
  );

DROP POLICY IF EXISTS student_sessions_write ON public.student_sessions;
CREATE POLICY student_sessions_write ON public.student_sessions
  FOR ALL USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
  );

DROP POLICY IF EXISTS lessons_select ON public.lessons;
CREATE POLICY lessons_select ON public.lessons
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
      OR (public.eduflow_current_role() = 'مدرس' AND public.eduflow_teacher_owns_group(group_id))
      OR (
        public.eduflow_current_role() = 'طالب'
        AND is_published = true
        AND EXISTS (
          SELECT 1 FROM public.group_enrollments ge
          WHERE ge.group_id = lessons.group_id
            AND ge.student_id = (SELECT student_id FROM public.eduflow_current_user())
        )
      )
    )
  );

DROP POLICY IF EXISTS lessons_write ON public.lessons;
CREATE POLICY lessons_write ON public.lessons
  FOR ALL USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_is_center_admin()
      OR (public.eduflow_current_role() = 'مدرس' AND public.eduflow_teacher_owns_group(group_id))
    )
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_is_center_admin()
      OR (public.eduflow_current_role() = 'مدرس' AND public.eduflow_teacher_owns_group(group_id))
    )
  );

DROP POLICY IF EXISTS online_exams_select ON public.online_exams;
CREATE POLICY online_exams_select ON public.online_exams
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_is_center_admin()
      OR (public.eduflow_current_role() = 'مدرس' AND public.eduflow_teacher_owns_group(group_id))
      OR (
        public.eduflow_current_role() = 'طالب'
        AND is_published = true
        AND EXISTS (
          SELECT 1 FROM public.group_enrollments ge
          WHERE ge.group_id = online_exams.group_id
            AND ge.student_id = (SELECT student_id FROM public.eduflow_current_user())
        )
      )
    )
  );

DROP POLICY IF EXISTS online_exams_write ON public.online_exams;
CREATE POLICY online_exams_write ON public.online_exams
  FOR ALL USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_is_center_admin()
      OR (public.eduflow_current_role() = 'مدرس' AND public.eduflow_teacher_owns_group(group_id))
    )
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_is_center_admin()
      OR (public.eduflow_current_role() = 'مدرس' AND public.eduflow_teacher_owns_group(group_id))
    )
  );

DROP POLICY IF EXISTS exam_attempts_select ON public.exam_attempts;
CREATE POLICY exam_attempts_select ON public.exam_attempts
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_is_center_admin()
      OR (
        public.eduflow_current_role() = 'مدرس'
        AND EXISTS (
          SELECT 1 FROM public.online_exams oe
          WHERE oe.id = exam_attempts.exam_id
            AND public.eduflow_teacher_owns_group(oe.group_id)
        )
      )
      OR (public.eduflow_current_role() = 'طالب' AND student_id = (SELECT student_id FROM public.eduflow_current_user()))
      OR (public.eduflow_current_role() = 'ولي أمر' AND public.eduflow_guardian_owns_student(student_id))
    )
  );

DROP POLICY IF EXISTS exam_attempts_write ON public.exam_attempts;
CREATE POLICY exam_attempts_write ON public.exam_attempts
  FOR ALL USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_is_center_admin()
      OR (public.eduflow_current_role() = 'طالب' AND student_id = (SELECT student_id FROM public.eduflow_current_user()))
    )
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_is_center_admin()
      OR (public.eduflow_current_role() = 'طالب' AND student_id = (SELECT student_id FROM public.eduflow_current_user()))
    )
  );

DROP POLICY IF EXISTS assignments_policy ON public.assignments;
CREATE POLICY assignments_policy ON public.assignments
  FOR ALL USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_is_center_admin()
      OR (public.eduflow_current_role() = 'مدرس' AND public.eduflow_teacher_owns_group(group_id))
    )
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_is_center_admin()
      OR (public.eduflow_current_role() = 'مدرس' AND public.eduflow_teacher_owns_group(group_id))
    )
  );

DROP POLICY IF EXISTS assignments_student_select ON public.assignments;
CREATE POLICY assignments_student_select ON public.assignments
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() = 'طالب'
    AND EXISTS (
      SELECT 1 FROM public.group_enrollments ge
      WHERE ge.group_id = assignments.group_id
        AND ge.student_id = (SELECT student_id FROM public.eduflow_current_user())
    )
  );

DROP POLICY IF EXISTS assignment_submissions_policy ON public.assignment_submissions;
DROP POLICY IF EXISTS assignment_submissions_select ON public.assignment_submissions;
CREATE POLICY assignment_submissions_select ON public.assignment_submissions
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_is_center_admin()
      OR (
        public.eduflow_current_role() = 'مدرس'
        AND EXISTS (
          SELECT 1 FROM public.assignments a
          WHERE a.id = assignment_submissions.assignment_id
            AND public.eduflow_teacher_owns_group(a.group_id)
        )
      )
      OR (public.eduflow_current_role() = 'طالب' AND student_id = (SELECT student_id FROM public.eduflow_current_user()))
    )
  );

DROP POLICY IF EXISTS assignment_submissions_write ON public.assignment_submissions;
DROP POLICY IF EXISTS assignment_submissions_insert ON public.assignment_submissions;
CREATE POLICY assignment_submissions_insert ON public.assignment_submissions
  FOR INSERT WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_is_center_admin()
      OR (public.eduflow_current_role() = 'طالب' AND student_id = (SELECT student_id FROM public.eduflow_current_user()))
    )
  );

DROP POLICY IF EXISTS assignment_submissions_update ON public.assignment_submissions;
CREATE POLICY assignment_submissions_update ON public.assignment_submissions
  FOR UPDATE USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_is_center_admin()
      OR (
        public.eduflow_current_role() = 'مدرس'
        AND EXISTS (
          SELECT 1 FROM public.assignments a
          WHERE a.id = assignment_submissions.assignment_id
            AND public.eduflow_teacher_owns_group(a.group_id)
        )
      )
      OR (public.eduflow_current_role() = 'طالب' AND student_id = (SELECT student_id FROM public.eduflow_current_user()))
    )
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_is_center_admin()
      OR (
        public.eduflow_current_role() = 'مدرس'
        AND EXISTS (
          SELECT 1 FROM public.assignments a
          WHERE a.id = assignment_submissions.assignment_id
            AND public.eduflow_teacher_owns_group(a.group_id)
        )
      )
      OR (public.eduflow_current_role() = 'طالب' AND student_id = (SELECT student_id FROM public.eduflow_current_user()))
    )
  );

DROP POLICY IF EXISTS assignment_submissions_delete ON public.assignment_submissions;
CREATE POLICY assignment_submissions_delete ON public.assignment_submissions
  FOR DELETE USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_is_center_admin()
  );

DROP POLICY IF EXISTS inventory_items_policy ON public.inventory_items;
DROP POLICY IF EXISTS inventory_items_select ON public.inventory_items;
CREATE POLICY inventory_items_select ON public.inventory_items
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب', 'ريسبشن')
  );

DROP POLICY IF EXISTS inventory_items_write ON public.inventory_items;
CREATE POLICY inventory_items_write ON public.inventory_items
  FOR ALL USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب')
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب')
  );

DROP POLICY IF EXISTS inventory_tx_policy ON public.inventory_transactions;
CREATE POLICY inventory_tx_policy ON public.inventory_transactions
  FOR ALL USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب', 'ريسبشن')
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب', 'ريسبشن')
  );

DROP POLICY IF EXISTS leads_policy ON public.leads;
CREATE POLICY leads_policy ON public.leads
  FOR ALL USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن')
  );

DROP POLICY IF EXISTS staff_attendance_policy ON public.staff_attendance;
CREATE POLICY staff_attendance_policy ON public.staff_attendance
  FOR ALL USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_is_center_admin()
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_is_center_admin()
  );

DROP POLICY IF EXISTS staff_payrolls_policy ON public.staff_payrolls;
CREATE POLICY staff_payrolls_policy ON public.staff_payrolls
  FOR ALL USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب')
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'محاسب')
  );

DROP POLICY IF EXISTS point_entries_select ON public.point_entries;
CREATE POLICY point_entries_select ON public.point_entries
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن', 'مدرس')
      OR (public.eduflow_current_role() = 'طالب' AND student_id = (SELECT student_id FROM public.eduflow_current_user()))
      OR (public.eduflow_current_role() = 'ولي أمر' AND public.eduflow_guardian_owns_student(student_id))
    )
  );

DROP POLICY IF EXISTS point_entries_write ON public.point_entries;
CREATE POLICY point_entries_write ON public.point_entries
  FOR ALL USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'مدرس')
  )
  WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'مدرس')
  );

DROP POLICY IF EXISTS file_assets_select ON public.file_assets;
CREATE POLICY file_assets_select ON public.file_assets
  FOR SELECT USING (
    center_id = public.eduflow_current_center_id()
    AND (
      public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن', 'مدرس')
      OR (public.eduflow_current_role() = 'طالب' AND student_id = (SELECT student_id FROM public.eduflow_current_user()))
      OR (public.eduflow_current_role() = 'ولي أمر' AND student_id IS NOT NULL AND public.eduflow_guardian_owns_student(student_id))
    )
  );

DROP POLICY IF EXISTS file_assets_write ON public.file_assets;
DROP POLICY IF EXISTS file_assets_insert ON public.file_assets;
CREATE POLICY file_assets_insert ON public.file_assets
  FOR INSERT WITH CHECK (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_current_role() IN ('مالك', 'مدير', 'ريسبشن', 'مدرس')
  );

DROP POLICY IF EXISTS file_assets_delete ON public.file_assets;
CREATE POLICY file_assets_delete ON public.file_assets
  FOR DELETE USING (
    center_id = public.eduflow_current_center_id()
    AND public.eduflow_is_center_admin()
  );

-- ACTIVITY LOG (APPEND-ONLY: SELECT for Owner/Admin/SuperAdmin, INSERT within center, NO UPDATE/DELETE)
DROP POLICY IF EXISTS activity_log_select ON public.activity_log;
CREATE POLICY activity_log_select ON public.activity_log
  FOR SELECT USING (
    public.eduflow_is_super_admin()
    OR (center_id = public.eduflow_current_center_id() AND public.eduflow_is_center_admin())
  );

DROP POLICY IF EXISTS activity_log_insert ON public.activity_log;
CREATE POLICY activity_log_insert ON public.activity_log
  FOR INSERT WITH CHECK (
    center_id = public.eduflow_current_center_id()
  );

-- ============================================================================
-- 11. REALTIME PUBLICATION FOUNDATION
-- ============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE
        public.students, public.groups, public.sessions,
        public.attendance_records, public.invoices, public.payments;
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END;
  END IF;
END;
$$;

COMMIT;
