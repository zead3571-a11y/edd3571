import { Branch, Center, Student, StudentNote } from '../../types/eduflow';
import type { EntityCollectionsMap } from '../../data/storageAdapter';
import {
  DEFAULT_BRANCH_NAME_AR,
  backfillBranchIds,
  defaultBranchIdForCenter,
  ensureDefaultBranchForCenter,
} from './migrationVerifier';

export interface SupabaseCenterRow {
  id: string;
  name: string;
  governorate: string;
  city: string;
  address?: string | null;
  phone?: string | null;
  stages?: string[] | null;
  current_plan_id?: string | null;
  status?: string | null;
  created_at?: string | null;
}

export interface SupabaseBranchRow {
  id: string;
  center_id: string;
  name: string;
  is_default: boolean;
  status?: string | null;
  address?: string | null;
  phone?: string | null;
  created_at?: string | null;
}

export interface SupabaseStudentRow {
  id: string;
  center_id: string;
  branch_id: string;
  user_id?: string | null;
  code: string;
  full_name: string;
  stage: string;
  phone?: string | null;
  parent_name?: string | null;
  parent_phone?: string | null;
  monthly_fee?: number | null;
  standing_discount?: number | null;
  monthly_fee_override?: number | null;
  status?: string | null;
  qr_token?: string | null;
  qr_generated_at?: string | null;
  notes?: StudentNote[] | null;
  created_at?: string | null;
}

export interface PilotMigrationPayload {
  centerId: string;
  defaultBranchId: string;
  center: SupabaseCenterRow | null;
  branches: SupabaseBranchRow[];
  students: SupabaseStudentRow[];
}

function normalizeStudentCode(code?: string | null): string {
  return (code || '').trim().toUpperCase();
}

function normalizeCenterBranches(
  branches: Branch[],
  center: Center | undefined,
  centerId: string
): Branch[] {
  const withDefault = center
    ? ensureDefaultBranchForCenter(center, branches.filter((b) => b.centerId === centerId))
    : ensureDefaultBranchForCenter(
        { id: centerId, address: '', phone: '', createdAt: new Date().toISOString() },
        branches.filter((b) => b.centerId === centerId)
      );

  const canonicalDefaultId = defaultBranchIdForCenter(centerId);
  let hasDefault = false;
  return withDefault.map((b) => {
    const isCanonical = b.id === canonicalDefaultId;
    const isDefault = isCanonical || (!hasDefault && Boolean(b.isDefault));
    if (isDefault) hasDefault = true;
    return {
      ...b,
      centerId,
      isDefault,
      name: b.name?.trim() || DEFAULT_BRANCH_NAME_AR,
      status: b.status || 'active',
    };
  });
}

export function mapStudentToSupabaseRow(
  student: Student,
  centerId: string,
  branchId?: string
): SupabaseStudentRow {
  const safeBranchId = (branchId || student.branchId || defaultBranchIdForCenter(centerId)).trim();
  const fullName = (student.fullName || student.name || '').trim();
  const parentName = (student.parent?.name || student.parentName || '').trim();
  const parentPhone = (student.parent?.phone || student.parentPhone || '').trim();
  const notes = Array.isArray(student.notes) ? student.notes : [];

  return {
    id: student.id,
    center_id: centerId,
    branch_id: safeBranchId,
    user_id: student.userId ?? null,
    code: normalizeStudentCode(student.code) || `S-${student.id.slice(-6).toUpperCase()}`,
    full_name: fullName,
    stage: (student.stage || '').trim(),
    phone: (student.phone || '').trim(),
    parent_name: parentName,
    parent_phone: parentPhone,
    monthly_fee: typeof student.monthlyFee === 'number' ? student.monthlyFee : 400,
    standing_discount:
      typeof student.standingDiscount === 'number' ? student.standingDiscount : 0,
    monthly_fee_override:
      typeof student.monthlyFeeOverride === 'number' ? student.monthlyFeeOverride : null,
    status: student.status === 'inactive' ? 'inactive' : 'active',
    qr_token: student.qrToken || null,
    qr_generated_at: student.qrGeneratedAt || null,
    notes,
    created_at: student.createdAt || new Date().toISOString(),
  };
}

export function mapSupabaseRowToStudent(
  row: SupabaseStudentRow,
  existingLocal?: Student
): Student {
  const fullName = (row.full_name || existingLocal?.fullName || existingLocal?.name || '').trim();
  const parentName = (row.parent_name ?? existingLocal?.parentName ?? '').trim();
  const parentPhone = (row.parent_phone ?? existingLocal?.parentPhone ?? '').trim();
  const notes = Array.isArray(row.notes)
    ? row.notes
    : Array.isArray(existingLocal?.notes)
      ? existingLocal.notes
      : [];

  return {
    id: row.id,
    centerId: row.center_id,
    branchId: row.branch_id || defaultBranchIdForCenter(row.center_id),
    userId: row.user_id ?? existingLocal?.userId,
    code: row.code,
    fullName,
    name: fullName,
    stage: row.stage,
    phone: row.phone ?? existingLocal?.phone ?? '',
    parentName,
    parentPhone,
    parent: {
      name: parentName,
      phone: parentPhone,
    },
    groupIds: Array.isArray(existingLocal?.groupIds) ? existingLocal.groupIds : [],
    monthlyFee:
      typeof row.monthly_fee === 'number'
        ? row.monthly_fee
        : existingLocal?.monthlyFee ?? 400,
    standingDiscount:
      typeof row.standing_discount === 'number'
        ? row.standing_discount
        : existingLocal?.standingDiscount,
    monthlyFeeOverride:
      typeof row.monthly_fee_override === 'number'
        ? row.monthly_fee_override
        : row.monthly_fee_override === null
          ? undefined
          : existingLocal?.monthlyFeeOverride,
    standingDiscountConfig: existingLocal?.standingDiscountConfig,
    guardianIds: existingLocal?.guardianIds,
    guardianUserIds: existingLocal?.guardianUserIds,
    paymentStatus: existingLocal?.paymentStatus ?? 'pending',
    lastAttendance: existingLocal?.lastAttendance ?? 'لم يحضر بعد',
    attendanceRate: existingLocal?.attendanceRate ?? 100,
    status: row.status === 'inactive' ? 'inactive' : 'active',
    qrToken: row.qr_token ?? undefined,
    qrGeneratedAt: row.qr_generated_at ?? undefined,
    notes,
    createdAt: row.created_at || existingLocal?.createdAt || new Date().toISOString(),
  };
}

export function mapSupabaseCenterRowToCenter(
  row: SupabaseCenterRow,
  existingLocal?: Center
): Center {
  return {
    id: row.id,
    name: row.name,
    governorate: row.governorate,
    city: row.city,
    address: row.address ?? existingLocal?.address ?? '',
    phone: row.phone ?? existingLocal?.phone ?? '',
    stages: Array.isArray(row.stages)
      ? row.stages
      : existingLocal?.stages || ['الصف الأول الثانوي', 'الصف الثاني الثانوي', 'الصف الثالث الثانوي'],
    currentPlanId:
      (row.current_plan_id as Center['currentPlanId']) ||
      existingLocal?.currentPlanId ||
      'pro',
    status:
      (row.status as Center['status']) || existingLocal?.status || 'active',
    createdAt: row.created_at || existingLocal?.createdAt || new Date().toISOString(),
  };
}

export function mapSupabaseBranchRowToBranch(row: SupabaseBranchRow): Branch {
  return {
    id: row.id,
    centerId: row.center_id,
    name: row.name || DEFAULT_BRANCH_NAME_AR,
    isDefault: Boolean(row.is_default),
    status: row.status === 'inactive' ? 'inactive' : 'active',
    address: row.address ?? '',
    phone: row.phone ?? '',
    createdAt: row.created_at || new Date().toISOString(),
  };
}

/**
 * Deduplicates center students by primary ID and normalized (center_id, code)
 * so repeated Pilot Migration runs never create duplicate student rows or hit
 * UNIQUE(center_id, code) constraint errors.
 */
export function dedupeStudentsForPilotMigration(
  students: Student[],
  centerId: string,
  defaultBranchId: string
): SupabaseStudentRow[] {
  const seenIds = new Set<string>();
  const seenCodes = new Set<string>();
  const rows: SupabaseStudentRow[] = [];

  for (const student of students) {
    if ((student.centerId || centerId) !== centerId) continue;
    if (!student.id || seenIds.has(student.id)) continue;

    const mapped = mapStudentToSupabaseRow(student, centerId, student.branchId || defaultBranchId);
    const normalizedCode = normalizeStudentCode(mapped.code);
    if (seenCodes.has(normalizedCode)) {
      continue;
    }

    seenIds.add(mapped.id);
    seenCodes.add(normalizedCode);
    rows.push(mapped);
  }

  return rows;
}

/**
 * Builds the exact Sprint 2 Pilot Migration slice (Center + Branches + Students)
 * while leaving all non-migrated modules strictly on LocalStorageAdapter.
 */
export function buildPilotMigrationPayload(
  collections: EntityCollectionsMap,
  centerId: string
): PilotMigrationPayload {
  const backfilled = backfillBranchIds(collections);
  const center = backfilled.centers.find((c) => c.id === centerId);
  const centerBranches = normalizeCenterBranches(backfilled.branches, center, centerId);
  const defaultBranch =
    centerBranches.find((b) => b.isDefault) || centerBranches[0];
  const defaultBranchId = defaultBranch?.id || defaultBranchIdForCenter(centerId);
  const validBranchIds = new Set(centerBranches.map((b) => b.id));

  const students = dedupeStudentsForPilotMigration(
    backfilled.students.map((st) => ({
      ...st,
      branchId: st.branchId && validBranchIds.has(st.branchId) ? st.branchId : defaultBranchId,
    })),
    centerId,
    defaultBranchId
  );

  return {
    centerId,
    defaultBranchId,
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
          created_at: center.createdAt || new Date().toISOString(),
        }
      : null,
    branches: centerBranches.map((b) => ({
      id: b.id,
      center_id: centerId,
      name: b.name || DEFAULT_BRANCH_NAME_AR,
      is_default: Boolean(b.isDefault),
      status: b.status || 'active',
      address: b.address || '',
      phone: b.phone || '',
      created_at: b.createdAt || new Date().toISOString(),
    })),
    students,
  };
}

/**
 * Reconciles student rows during idempotent Pilot Migration against existing remote
 * rows by matching (center_id, code) to existing remote IDs so re-runs never duplicate.
 */
export function alignPilotStudentsWithExistingRemote(
  pilotStudents: SupabaseStudentRow[],
  existingRemoteRows: Array<{ id: string; code: string }>
): SupabaseStudentRow[] {
  const idByCode = new Map<string, string>();
  for (const row of existingRemoteRows) {
    const normCode = normalizeStudentCode(row.code);
    if (normCode) idByCode.set(normCode, row.id);
  }

  const dedupedByFinalId = new Map<string, SupabaseStudentRow>();
  for (const row of pilotStudents) {
    const normCode = normalizeStudentCode(row.code);
    const existingIdForCode = idByCode.get(normCode);
    const finalId = existingIdForCode || row.id;
    dedupedByFinalId.set(finalId, {
      ...row,
      id: finalId,
      code: normCode || row.code,
    });
  }

  return Array.from(dedupedByFinalId.values());
}

/**
 * Merges authoritative Supabase student rows for activeCenterId into local storage
 * collection while preserving non-migrated fields (groupIds, paymentStatus, etc.)
 * and keeping rows from other centers untouched.
 */
export function mergeRemoteStudentsIntoLocal(
  localStudents: Student[],
  remoteRows: SupabaseStudentRow[],
  activeCenterId: string
): Student[] {
  const localById = new Map(localStudents.map((s) => [s.id, s]));
  const otherCenterStudents = localStudents.filter((s) => s.centerId !== activeCenterId);

  const mergedCenterStudents: Student[] = [];
  const seenRemoteIds = new Set<string>();
  for (const row of remoteRows) {
    if (row.center_id !== activeCenterId) continue;
    if (seenRemoteIds.has(row.id)) continue;
    seenRemoteIds.add(row.id);
    mergedCenterStudents.push(mapSupabaseRowToStudent(row, localById.get(row.id)));
  }

  return [...mergedCenterStudents, ...otherCenterStudents];
}

/**
 * Idempotent handler for Supabase Realtime INSERT/UPDATE/DELETE student events
 * so two connected devices remain synchronized without duplicating rows.
 */
export function applyRealtimeStudentEvent(
  localStudents: Student[],
  eventType: 'INSERT' | 'UPDATE' | 'DELETE',
  newRow?: SupabaseStudentRow | null,
  oldRow?: { id?: string } | null
): Student[] {
  if (eventType === 'DELETE') {
    const deleteId = oldRow?.id;
    if (!deleteId) return localStudents;
    return localStudents.filter((s) => s.id !== deleteId);
  }

  if (!newRow || !newRow.id) return localStudents;
  const existingIdx = localStudents.findIndex((s) => s.id === newRow.id);
  const existingLocal = existingIdx >= 0 ? localStudents[existingIdx] : undefined;
  const nextStudent = mapSupabaseRowToStudent(newRow, existingLocal);

  if (existingIdx >= 0) {
    const copy = [...localStudents];
    copy[existingIdx] = nextStudent;
    return copy;
  }

  return [nextStudent, ...localStudents];
}

export function mergeRemoteCentersAndBranches(params: {
  localCenters: Center[];
  localBranches: Branch[];
  remoteCenters: SupabaseCenterRow[];
  remoteBranches: SupabaseBranchRow[];
  activeCenterId: string;
}): { centers: Center[]; branches: Branch[] } {
  const localCenterById = new Map(params.localCenters.map((c) => [c.id, c]));
  const otherCenters = params.localCenters.filter((c) => c.id !== params.activeCenterId);
  const mergedCenterRows = params.remoteCenters
    .filter((c) => c.id === params.activeCenterId)
    .map((c) => mapSupabaseCenterRowToCenter(c, localCenterById.get(c.id)));

  const nextCenters =
    mergedCenterRows.length > 0
      ? [...mergedCenterRows, ...otherCenters]
      : params.localCenters;

  const otherBranches = params.localBranches.filter((b) => b.centerId !== params.activeCenterId);
  const mergedBranches = params.remoteBranches
    .filter((b) => b.center_id === params.activeCenterId)
    .map(mapSupabaseBranchRowToBranch);

  const activeCenter = nextCenters.find((c) => c.id === params.activeCenterId);
  const ensuredBranches = ensureDefaultBranchForCenter(
    activeCenter || {
      id: params.activeCenterId,
      address: '',
      phone: '',
      createdAt: new Date().toISOString(),
    },
    mergedBranches
  );

  return {
    centers: nextCenters,
    branches: [...ensuredBranches, ...otherBranches],
  };
}
