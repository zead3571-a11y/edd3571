import { Branch, Center } from '../../types/eduflow';
import { DEFAULT_CENTER_ID } from '../../data/seedData';
import type { EduflowBackupPayload, EntityCollectionsMap } from '../../data/storageAdapter';

export const DEFAULT_BRANCH_SUFFIX = ':default';
export const DEFAULT_BRANCH_NAME_AR = 'الفرع الرئيسي';

export function defaultBranchIdForCenter(centerId: string): string {
  const safeId = (centerId || DEFAULT_CENTER_ID).trim();
  return `${safeId}${DEFAULT_BRANCH_SUFFIX}`;
}

export function ensureDefaultBranchForCenter(
  center: Pick<Center, 'id' | 'address' | 'phone' | 'createdAt'>,
  existingBranches: Branch[]
): Branch[] {
  const centerBranches = existingBranches.filter((b) => b.centerId === center.id);
  if (centerBranches.some((b) => b.isDefault)) {
    return existingBranches;
  }
  const defaultBranch: Branch = {
    id: defaultBranchIdForCenter(center.id),
    centerId: center.id,
    name: DEFAULT_BRANCH_NAME_AR,
    isDefault: true,
    status: 'active',
    address: center.address || '',
    phone: center.phone || '',
    createdAt: center.createdAt || new Date().toISOString(),
  };
  return [defaultBranch, ...existingBranches];
}

export const BRANCH_SCOPED_ENTITY_KEYS = [
  'users',
  'guardians',
  'studentGuardians',
  'students',
  'teachers',
  'groups',
  'sessions',
  'attendanceRecords',
  'invoices',
  'payments',
  'discounts',
  'expenses',
  'settlements',
  'messages',
  'assessments',
  'activityLog',
  'consents',
  'faceTemplates',
  'rooms',
  'studentAccounts',
  'studentSessions',
  'fileAssets',
  'lessons',
  'onlineExams',
  'examAttempts',
  'assignments',
  'assignmentSubmissions',
  'cashShifts',
  'inventoryItems',
  'inventoryTransactions',
  'leads',
  'staffAttendance',
  'staffPayrolls',
  'installmentPlans',
  'pointEntries',
] as const;

/**
 * Ensures every center has a default branch and every branch-scoped record carries
 * both centerId (primary tenant boundary) and a matching branchId.
 */
export function backfillBranchIds(collections: EntityCollectionsMap): EntityCollectionsMap {
  let nextBranches = Array.isArray(collections.branches) ? [...collections.branches] : [];
  for (const center of collections.centers) {
    nextBranches = ensureDefaultBranchForCenter(center, nextBranches);
  }

  const branchMapByCenter = new Map<string, Set<string>>();
  const defaultBranchByCenter = new Map<string, string>();
  for (const br of nextBranches) {
    if (!branchMapByCenter.has(br.centerId)) {
      branchMapByCenter.set(br.centerId, new Set());
    }
    branchMapByCenter.get(br.centerId)!.add(br.id);
    if (br.isDefault || !defaultBranchByCenter.has(br.centerId)) {
      defaultBranchByCenter.set(br.centerId, br.id);
    }
  }

  const next: EntityCollectionsMap = {
    ...collections,
    branches: nextBranches,
  };

  for (const key of BRANCH_SCOPED_ENTITY_KEYS) {
    const items = collections[key] as unknown as Array<{
      centerId?: string;
      branchId?: string;
    }>;
    if (!Array.isArray(items)) continue;
    (next[key] as unknown as Array<{ centerId?: string; branchId?: string }>) = items.map(
      (item) => {
        const cid = item.centerId || DEFAULT_CENTER_ID;
        const validSet = branchMapByCenter.get(cid);
        const fallbackBranch = defaultBranchByCenter.get(cid) || defaultBranchIdForCenter(cid);
        const branchId =
          item.branchId && validSet?.has(item.branchId) ? item.branchId : fallbackBranch;
        return {
          ...item,
          centerId: cid,
          branchId,
        };
      }
    );
  }

  return next;
}

export interface MigrationIntegrityIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

export interface MigrationIntegrityReport {
  valid: boolean;
  centerId: string;
  issues: MigrationIntegrityIssue[];
  counts: Record<string, number>;
}

/**
 * Verifies tenant isolation, default branch existence, and relational foreign-key
 * consistency before migrating LocalStorage state to Supabase PostgreSQL.
 */
export function verifyMigrationIntegrity(
  payload: Pick<EduflowBackupPayload, 'centerId' | 'collections'>,
  expectedCenterId?: string
): MigrationIntegrityReport {
  const targetCenterId = expectedCenterId || payload.centerId || DEFAULT_CENTER_ID;
  const cols = backfillBranchIds(payload.collections);
  const issues: MigrationIntegrityIssue[] = [];

  const targetCenter = cols.centers.find((c) => c.id === targetCenterId);
  if (!targetCenter) {
    issues.push({
      severity: 'error',
      code: 'CENTER_NOT_FOUND',
      message: `السنتر المطلوب ترحيله (${targetCenterId}) غير موجود في بيانات النسخة.`,
    });
  }

  const defaultBranch = cols.branches.find((b) => b.centerId === targetCenterId && b.isDefault);
  if (!defaultBranch) {
    issues.push({
      severity: 'error',
      code: 'DEFAULT_BRANCH_MISSING',
      message: `لا يوجد فرع افتراضي (الفرع الرئيسي) للسنتر (${targetCenterId}).`,
    });
  }

  const branchIdsForCenter = new Set(
    cols.branches.filter((b) => b.centerId === targetCenterId).map((b) => b.id)
  );

  // Detect any cross-center contamination inside scoped tables when migrating a single center
  const checkCrossTenant = (label: string, rows: Array<{ id?: string; centerId?: string; branchId?: string }>) => {
    for (const row of rows) {
      if (row.centerId && row.centerId !== targetCenterId) {
        issues.push({
          severity: 'error',
          code: 'CROSS_TENANT_LEAK',
          message: `سجل في (${label}) يحمل centerId مختلف (${row.centerId}) عن السنتر الهدف (${targetCenterId}).`,
        });
        break;
      }
      if (row.branchId && !branchIdsForCenter.has(row.branchId)) {
        issues.push({
          severity: 'error',
          code: 'INVALID_BRANCH_SCOPE',
          message: `سجل في (${label}) يشير إلى فرع (${row.branchId}) غير تابع للسنتر (${targetCenterId}).`,
        });
        break;
      }
    }
  };

  const students = cols.students.filter((s) => s.centerId === targetCenterId);
  const teachers = cols.teachers.filter((t) => t.centerId === targetCenterId);
  const guardians = cols.guardians.filter((g) => g.centerId === targetCenterId);
  const studentGuardians = cols.studentGuardians.filter((sg) => sg.centerId === targetCenterId);
  const groups = cols.groups.filter((g) => g.centerId === targetCenterId);
  const sessions = cols.sessions.filter((s) => s.centerId === targetCenterId);
  const attendanceRecords = cols.attendanceRecords.filter((a) => a.centerId === targetCenterId);
  const invoices = cols.invoices.filter((i) => i.centerId === targetCenterId);
  const payments = cols.payments.filter((p) => p.centerId === targetCenterId);

  if (expectedCenterId) {
    checkCrossTenant('students', cols.students);
    checkCrossTenant('teachers', cols.teachers);
    checkCrossTenant('groups', cols.groups);
    checkCrossTenant('invoices', cols.invoices);
    checkCrossTenant('payments', cols.payments);
  }

  const studentIds = new Set(students.map((s) => s.id));
  const teacherIds = new Set(teachers.map((t) => t.id));
  const guardianIds = new Set(guardians.map((g) => g.id));
  const groupIds = new Set(groups.map((g) => g.id));
  const sessionIds = new Set(sessions.map((s) => s.id));
  const invoiceIds = new Set(invoices.map((i) => i.id));

  for (const g of groups) {
    if (!teacherIds.has(g.teacherId)) {
      issues.push({
        severity: 'error',
        code: 'ORPHAN_GROUP_TEACHER',
        message: `المجموعة «${g.name}» مرتبطة بمدرس غير موجود (${g.teacherId}).`,
      });
    }
  }

  for (const st of students) {
    for (const gid of st.groupIds || []) {
      if (!groupIds.has(gid)) {
        issues.push({
          severity: 'warning',
          code: 'ORPHAN_STUDENT_GROUP',
          message: `الطالب «${st.name}» مرتبط بمجموعة غير موجودة (${gid}).`,
        });
      }
    }
  }

  for (const inv of invoices) {
    if (!studentIds.has(inv.studentId)) {
      issues.push({
        severity: 'error',
        code: 'ORPHAN_INVOICE_STUDENT',
        message: `الفاتورة (${inv.number}) مرتبطة بطالب غير موجود (${inv.studentId}).`,
      });
    }
  }

  for (const pay of payments) {
    if (!invoiceIds.has(pay.invoiceId)) {
      issues.push({
        severity: 'error',
        code: 'ORPHAN_PAYMENT_INVOICE',
        message: `الإيصال (${pay.receiptNumber}) مرتبط بفاتورة غير موجودة (${pay.invoiceId}).`,
      });
    }
    if (!studentIds.has(pay.studentId)) {
      issues.push({
        severity: 'error',
        code: 'ORPHAN_PAYMENT_STUDENT',
        message: `الإيصال (${pay.receiptNumber}) مرتبط بطالب غير موجود (${pay.studentId}).`,
      });
    }
  }

  for (const att of attendanceRecords) {
    if (!sessionIds.has(att.sessionId) || !studentIds.has(att.studentId)) {
      issues.push({
        severity: 'error',
        code: 'ORPHAN_ATTENDANCE_RECORD',
        message: `سجل حضور (${att.id}) يشير إلى حصة أو طالب غير موجود.`,
      });
    }
  }

  for (const sg of studentGuardians) {
    if (!studentIds.has(sg.studentId) || !guardianIds.has(sg.guardianId)) {
      issues.push({
        severity: 'error',
        code: 'ORPHAN_STUDENT_GUARDIAN',
        message: `رابط ولي أمر (${sg.id}) يشير إلى طالب أو ولي أمر غير موجود.`,
      });
    }
  }

  const counts: Record<string, number> = {
    branches: branchIdsForCenter.size,
    rooms: cols.rooms.filter((r) => (r.centerId || targetCenterId) === targetCenterId).length,
    teachers: teachers.length,
    guardians: guardians.length,
    students: students.length,
    student_guardians: studentGuardians.length,
    groups: groups.length,
    sessions: sessions.length,
    attendance_records: attendanceRecords.length,
    invoices: invoices.length,
    payments: payments.length,
    expenses: cols.expenses.filter((e) => e.centerId === targetCenterId).length,
    settlements: cols.settlements.filter((s) => s.centerId === targetCenterId).length,
    assessments: cols.assessments.filter((a) => a.centerId === targetCenterId).length,
    messages: cols.messages.filter((m) => m.centerId === targetCenterId).length,
  };

  return {
    valid: !issues.some((i) => i.severity === 'error'),
    centerId: targetCenterId,
    issues,
    counts,
  };
}

export function verifyMigratedCounts(
  expectedCounts: Record<string, number>,
  remoteCounts: Record<string, number>
): { verified: boolean; mismatches: Array<{ table: string; expected: number; actual: number }> } {
  const mismatches: Array<{ table: string; expected: number; actual: number }> = [];
  for (const [table, expected] of Object.entries(expectedCounts)) {
    const actual = remoteCounts[table] ?? 0;
    if (actual < expected) {
      mismatches.push({ table, expected, actual });
    }
  }
  return {
    verified: mismatches.length === 0,
    mismatches,
  };
}

export function buildRelationalMigrationRows(
  collections: EntityCollectionsMap,
  centerId: string
) {
  const cols = backfillBranchIds(collections);
  const fallbackBranch = defaultBranchIdForCenter(centerId);
  const center = cols.centers.find((c) => c.id === centerId);

  const branches = cols.branches
    .filter((b) => b.centerId === centerId)
    .map((b) => ({
      id: b.id,
      center_id: centerId,
      name: b.name,
      is_default: Boolean(b.isDefault),
      status: b.status || 'active',
      address: b.address || '',
      phone: b.phone || '',
      created_at: b.createdAt || new Date().toISOString(),
    }));

  const rooms = cols.rooms
    .filter((r) => (r.centerId || centerId) === centerId)
    .map((r) => ({
      id: r.id,
      center_id: centerId,
      branch_id: r.branchId || fallbackBranch,
      name: r.name,
      capacity: r.capacity,
    }));

  const teachers = cols.teachers
    .filter((t) => t.centerId === centerId)
    .map((t) => ({
      id: t.id,
      center_id: centerId,
      branch_id: t.branchId || fallbackBranch,
      name: t.name,
      phone: t.phone || '',
      subjects: t.subjects || [],
      compensation_type: t.compensation.type,
      center_percent: t.compensation.centerPercent ?? null,
      rent_amount: t.compensation.rentAmount ?? null,
      rent_mode: t.compensation.rentMode ?? null,
      per_session_amount: t.compensation.perSessionAmount ?? null,
      has_login_access: Boolean(t.hasLoginAccess),
      color: t.color || '#0F766E',
    }));

  const guardians = cols.guardians
    .filter((g) => g.centerId === centerId)
    .map((g) => ({
      id: g.id,
      center_id: centerId,
      branch_id: g.branchId || fallbackBranch,
      user_id: g.userId ?? null,
      name: g.name,
      email: g.email || null,
      phone: g.phone || '',
      created_at: g.createdAt || new Date().toISOString(),
    }));

  const students = cols.students
    .filter((s) => s.centerId === centerId)
    .map((s) => ({
      id: s.id,
      center_id: centerId,
      branch_id: s.branchId || fallbackBranch,
      user_id: s.userId ?? null,
      code: s.code,
      full_name: s.fullName || s.name,
      stage: s.stage,
      phone: s.phone || '',
      parent_name: s.parentName || '',
      parent_phone: s.parentPhone || '',
      monthly_fee: s.monthlyFee ?? 400,
      standing_discount: s.standingDiscount ?? 0,
      monthly_fee_override: s.monthlyFeeOverride ?? null,
      status: s.status || 'active',
      qr_token: s.qrToken ?? null,
      qr_generated_at: s.qrGeneratedAt ?? null,
      notes: s.notes || [],
      created_at: s.createdAt || new Date().toISOString(),
    }));

  const student_guardians = cols.studentGuardians
    .filter((sg) => sg.centerId === centerId)
    .map((sg) => ({
      id: sg.id,
      center_id: centerId,
      branch_id: sg.branchId || fallbackBranch,
      student_id: sg.studentId,
      guardian_id: sg.guardianId,
      guardian_user_id: sg.guardianUserId ?? null,
      relationship: sg.relationship || 'ولي أمر',
    }));

  const groups = cols.groups
    .filter((g) => g.centerId === centerId)
    .map((g) => ({
      id: g.id,
      center_id: centerId,
      branch_id: g.branchId || fallbackBranch,
      name: g.name,
      subject: g.subject,
      teacher_id: g.teacherId,
      stage: g.stage,
      days: g.days || [],
      start_time: g.startTime,
      end_time: g.endTime,
      room_id: g.roomId || null,
      room_name: g.room || '',
      capacity: g.capacity,
      monthly_price: g.monthlyPrice,
      start_date: g.startDate,
      status: g.status || 'active',
    }));

  const group_enrollments: Array<{
    center_id: string;
    branch_id: string;
    group_id: string;
    student_id: string;
  }> = [];
  for (const st of cols.students.filter((s) => s.centerId === centerId)) {
    for (const gid of st.groupIds || []) {
      group_enrollments.push({
        center_id: centerId,
        branch_id: st.branchId || fallbackBranch,
        group_id: gid,
        student_id: st.id,
      });
    }
  }

  const sessions = cols.sessions
    .filter((s) => s.centerId === centerId)
    .map((s) => ({
      id: s.id,
      center_id: centerId,
      branch_id: s.branchId || fallbackBranch,
      group_id: s.groupId,
      teacher_id: s.teacherId ?? null,
      date: s.date,
      type: s.type || 'regular',
      original_session_id: s.originalSessionId ?? null,
      time_label: s.timeLabel || '',
      room_id: s.roomId || null,
      status: s.status || 'upcoming',
      saved_at: s.savedAt ?? null,
    }));

  const attendance_records = cols.attendanceRecords
    .filter((a) => a.centerId === centerId)
    .map((a) => ({
      id: a.id,
      center_id: centerId,
      branch_id: a.branchId || fallbackBranch,
      session_id: a.sessionId,
      student_id: a.studentId,
      status: a.status,
      method: a.method || 'manual',
      confidence: a.confidence ?? null,
      marked_by: a.markedBy ?? null,
      marked_at: a.markedAt || new Date().toISOString(),
      note: a.note ?? null,
      compensated_by: a.compensatedBy ?? null,
    }));

  const invoices = cols.invoices
    .filter((inv) => inv.centerId === centerId)
    .map((inv) => ({
      id: inv.id,
      center_id: centerId,
      branch_id: inv.branchId || fallbackBranch,
      number: inv.number || inv.invoiceNumber,
      student_id: inv.studentId,
      group_id: inv.groupId || null,
      month: inv.month,
      base_amount: inv.baseAmount,
      discount_lines: inv.discountLines || [],
      net_amount: inv.netAmount,
      paid: inv.paid,
      due_date: inv.dueDate,
      status: inv.status,
      created_at: inv.createdAt || new Date().toISOString(),
    }));

  const payments = cols.payments
    .filter((p) => p.centerId === centerId)
    .map((p) => ({
      id: p.id,
      center_id: centerId,
      branch_id: p.branchId || fallbackBranch,
      receipt_number: p.receiptNumber,
      invoice_id: p.invoiceId,
      student_id: p.studentId,
      group_id: p.groupId || null,
      amount: p.amount,
      remaining_after: p.remainingAfter,
      method: p.method,
      date: p.date,
      recorded_by: p.recordedBy ?? null,
      note: p.note ?? null,
    }));

  const expenses = cols.expenses
    .filter((e) => e.centerId === centerId)
    .map((e) => ({
      id: e.id,
      center_id: centerId,
      branch_id: e.branchId || fallbackBranch,
      date: e.date,
      category: e.category,
      description: e.description,
      amount: e.amount,
      added_by: e.addedBy ?? null,
      attachment_name: e.attachmentName ?? null,
    }));

  const settlements = cols.settlements
    .filter((s) => s.centerId === centerId)
    .map((s) => ({
      id: s.id,
      center_id: centerId,
      branch_id: s.branchId || fallbackBranch,
      teacher_id: s.teacherId,
      month: s.month,
      gross_revenue: s.grossRevenue,
      teacher_share: s.teacherShare,
      center_share: s.centerShare,
      amount_paid: s.amountPaid,
      status: s.status,
      settled_at: s.settledAt ?? null,
      settled_by: s.settledBy ?? null,
      note: s.note ?? null,
    }));

  const assessments = cols.assessments
    .filter((a) => a.centerId === centerId)
    .map((a) => ({
      id: a.id,
      center_id: centerId,
      branch_id: a.branchId || fallbackBranch,
      title: a.title,
      type: a.type,
      group_id: a.groupId,
      date: a.date,
      max_score: a.maxScore,
      status: a.status,
      grades: a.grades || [],
    }));

  const messages = cols.messages
    .filter((m) => m.centerId === centerId)
    .map((m) => ({
      id: m.id,
      center_id: centerId,
      branch_id: m.branchId || fallbackBranch,
      student_id: m.studentId ?? null,
      recipient_name: m.recipientName,
      recipient_phone: m.recipientPhone,
      channel: m.channel || 'whatsapp',
      template_id: m.templateId ?? null,
      body: m.body,
      status: m.status,
      created_at: m.createdAt || new Date().toISOString(),
      sent_at: m.sentAt ?? null,
    }));

  return {
    center: center
      ? {
          id: center.id,
          name: center.name,
          governorate: center.governorate,
          city: center.city,
          address: center.address || '',
          phone: center.phone || '',
          stages: center.stages || [],
          current_plan_id: center.currentPlanId || 'pro',
          status: center.status || 'active',
        }
      : null,
    branches,
    rooms,
    teachers,
    guardians,
    students,
    student_guardians,
    groups,
    group_enrollments,
    sessions,
    attendance_records,
    invoices,
    payments,
    expenses,
    settlements,
    assessments,
    messages,
  };
}

/**
 * Small testable Foundation pilot slice (centers -> default branch -> students)
 * used to verify relational mapping & tenant isolation before any full LocalStorage cutover.
 */
export function buildPilotMigrationSlice(collections: EntityCollectionsMap, centerId: string) {
  const full = buildRelationalMigrationRows(collections, centerId);
  return {
    centerId,
    center: full.center,
    branches: full.branches,
    students: full.students,
  };
}

