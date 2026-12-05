# EDUFLOW — Supabase PostgreSQL Migrations

هذا المجلد هو مصدر الحقيقة الوحيد لتعديلات قاعدة البيانات في مشروع **EDUFLOW** على **Supabase PostgreSQL** متوافقاً مع **Supabase CLI**.

## 1. ملفات الترحيل القياسية (`supabase/migrations/`)

1. `20261205090000_eduflow_foundation_branches_rls.sql`
   - ينشئ هيكل الجداول متعدد المستأجرين المرتكز على `center_id` مع إضافة `branches` و`branch_id` لـ 43 جدولاً (بنية فقط دون بيانات تجريبية).
   - يضيف Trigger تلقائي (`trg_centers_auto_default_branch`) لإنشاء «الفرع الرئيسي» (`{center_id}:default`) عند إنشاء كل سنتر، مع حارس يمنع حذف الفرع الافتراضي أو نقل فرع/مستخدم بين السناتر دون صلاحية `مدير المنصة`.
   - يفعّل `ENABLE ROW LEVEL SECURITY` و`FORCE ROW LEVEL SECURITY` على جميع الجداول مع ضبط `SET search_path = pg_catalog, public` على دوال `SECURITY DEFINER`، وتقييد `activity_log` بالـ Append-only، و`payments` بالإدخال فقط للـ `ريسبشن`.

## 2. بيانات البذور التجريبية المنفصلة (`supabase/seeds/`)

- `supabase/seeds/hamed_elbailey_demo_seed.sql`
  - مفصولة بالكامل عن `supabase/migrations/` ومعطلة افتراضياً في `supabase/config.toml` (`enabled = false`) حتى لا تُدفع أي بيانات تجريبية إلى المشروع البعيد إلا بعد التأكيد الصريح.

## 3. ملفات التراجع (`supabase/rollbacks/`)

- `20261205090000_eduflow_foundation_branches_rls.down.sql` — يعكس إنشاء الجداول والدوال والـ Triggers بالكامل.
- `hamed_elbailey_demo_seed.down.sql` — يزيل بيانات البذور التجريبية فقط.

## 4. تنفيذ الترحيل عبر Supabase CLI (المسار المفضل)

```bash
npx supabase link --project-ref injopjovkpxjevsluduo
npx supabase migration list
npx supabase db push --remote
```

## 5. فحص الاتصال والجاهزية

بعد تطبيق الترحيلات، يتحقق المسار `GET /api/cloud/health` من:
- تهيئة المفاتيح العامة (`configured` و`jwksConfigured`) دون كشف أي قيم.
- اتصال خدمة المصادقة (`authReachable`).
- اتصال PostgREST / PostgreSQL وجاهزية الجداول (`dbReachable` و`schemaReady`).
