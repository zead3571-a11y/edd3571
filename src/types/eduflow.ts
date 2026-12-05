export enum UserRole {
  SUPER_ADMIN = 'مدير المنصة',
  OWNER = 'مالك',
  ADMIN = 'مدير',
  ACCOUNTANT = 'محاسب',
  RECEPTIONIST = 'ريسبشن',
  TEACHER = 'مدرس',
  PARENT = 'ولي أمر',
  STUDENT = 'طالب',
}

export enum ScreenId {
  LANDING = 'landing',
  LOGIN = 'login',
  ONBOARDING = 'onboarding',
  DASHBOARD = 'dashboard',
  STUDENTS = 'students',
  STUDENT_PROFILE = 'student_profile',
  TEACHERS = 'teachers',
  TEACHER_PROFILE = 'teacher_profile',
  GROUPS = 'groups',
  SCHEDULE = 'schedule',
  TAKE_ATTENDANCE = 'take_attendance',
  ATTENDANCE_SUMMARY = 'attendance_summary',
  ATTENDANCE_HISTORY = 'attendance_history',
  PAYMENTS = 'payments',
  LATE_PAYMENTS = 'late_payments',
  EXPENSES = 'expenses',
  ASSESSMENTS = 'assessments',
  NOTIFICATIONS = 'notifications',
  REPORTS = 'reports',
  SETTINGS = 'settings',
  SUBSCRIPTION = 'subscription',
  PARENT_PORTAL = 'parent_portal',
  STUDENT_LOGIN = 'student_login',
  STUDENT_PORTAL = 'student_portal',
  CASH_REGISTER = 'cash_register',
  INSTALLMENTS = 'installments',
  INVENTORY = 'inventory',
  REGISTRATION_CRM = 'registration_crm',
  ONLINE_REGISTRATION = 'online_registration',
  STAFF_PAYROLL = 'staff_payroll',
  AI_ASSISTANT = 'ai_assistant',
  SUPER_ADMIN = 'super_admin',
  DESIGN_SYSTEM = 'design_system',
}

export type ListStateMode = 'ready' | 'loading' | 'empty' | 'error';

export type PaymentStatus = 'paid' | 'partial' | 'pending' | 'overdue';
export type AttendanceStatus = 'present' | 'late' | 'absent' | 'unrecorded';
export type AttendanceMethod = 'manual' | 'qr' | 'face';
export type SessionStatus = 'recorded' | 'pending' | 'upcoming' | 'cancelled';
export type SessionType = 'regular' | 'makeup';
export type CompensationType = 'percentage' | 'fixed_rent' | 'per_session';
export type DayOfWeek = 'السبت' | 'الأحد' | 'الاثنين' | 'الثلاثاء' | 'الأربعاء' | 'الخميس' | 'الجمعة';

export type CenterAccountStatus = 'active' | 'trial' | 'suspended' | 'disabled';

export interface Center {
  id: string;
  centerId?: string;
  name: string;
  governorate: string;
  city: string;
  address: string;
  phone: string;
  stages: string[];
  currentPlanId: 'basic' | 'pro' | 'enterprise' | (string & {});
  status?: CenterAccountStatus;
  ownerUserId?: string;
  ownerName?: string;
  ownerEmail?: string;
  trialEndsAt?: string;
  notes?: string;
  createdAt: string;
}

export interface Branch {
  id: string;
  centerId: string;
  name: string;
  isDefault: boolean;
  status: 'active' | 'inactive';
  address?: string;
  phone?: string;
  createdAt: string;
}

export interface StudentNote {
  id: string;
  date: string;
  author: string;
  text: string;
}

export interface StudentParentInfo {
  name: string;
  phone: string;
}

export interface Guardian {
  id: string;
  centerId: string;
  branchId?: string;
  userId?: string;
  name: string;
  email: string;
  phone: string;
  createdAt: string;
}

export interface StudentGuardianLink {
  id: string;
  centerId: string;
  branchId?: string;
  studentId: string;
  guardianId: string;
  guardianUserId?: string;
  relationship: string;
}

export interface StandingDiscountConfig {
  type: 'scholarship' | 'waiver';
  value: number;
  reason: string;
  validFrom?: string;
  validTo?: string;
}

export interface Student {
  id: string;
  centerId: string;
  branchId?: string;
  userId?: string;
  code: string;
  fullName: string;
  name: string;
  stage: string;
  phone?: string;
  parent: StudentParentInfo;
  parentName: string;
  parentPhone: string;
  guardianIds?: string[];
  guardianUserIds?: string[];
  groupIds: string[];
  standingDiscount?: number;
  standingDiscountConfig?: StandingDiscountConfig;
  monthlyFee?: number;
  monthlyFeeOverride?: number;
  status: 'active' | 'inactive';
  paymentStatus: PaymentStatus;
  lastAttendance: string;
  attendanceRate: number;
  qrToken?: string;
  qrGeneratedAt?: string;
  notes: StudentNote[];
  createdAt: string;
}

export interface TeacherCompensation {
  type: 'percent' | 'rent' | 'per_session';
  centerPercent?: number;
  rentAmount?: number;
  rentMode?: 'monthly' | 'per_session';
  perSessionAmount?: number;
}

export interface Teacher {
  id: string;
  centerId: string;
  branchId?: string;
  name: string;
  phone: string;
  subjects: string[];
  compensation: TeacherCompensation;
  compensationType: CompensationType;
  compensationValue: number;
  rentMode?: 'monthly' | 'per_session';
  hasLoginAccess: boolean;
  color: string;
}

export interface Room {
  id: string;
  centerId?: string;
  branchId?: string;
  name: string;
  capacity: number;
}

export interface Group {
  id: string;
  centerId: string;
  branchId?: string;
  name: string;
  subject: string;
  teacherId: string;
  stage: string;
  days: DayOfWeek[];
  startTime: string;
  endTime: string;
  room: string;
  roomId: string;
  capacity: number;
  monthlyPrice: number;
  startDate: string;
  status: 'active' | 'full' | 'paused';
}

export interface GroupConflict {
  conflictingGroupId: string;
  conflictingGroupName: string;
  reason: 'room' | 'teacher' | 'both';
  day: DayOfWeek;
  timeRange: string;
}

export interface AttendanceEntry {
  studentId: string;
  status: AttendanceStatus;
  note?: string;
  messageStatus?: 'ready' | 'sent' | 'failed';
}

export interface AttendanceSession {
  id: string;
  centerId: string;
  branchId?: string;
  groupId: string;
  teacherId?: string;
  date: string;
  type: SessionType;
  originalSessionId?: string;
  timeLabel: string;
  roomId: string;
  status: SessionStatus;
  entries: AttendanceEntry[];
  savedAt?: string;
}

export interface AttendanceRecord {
  id: string;
  centerId: string;
  branchId?: string;
  sessionId: string;
  studentId: string;
  status: AttendanceStatus;
  method: AttendanceMethod;
  confidence?: number;
  markedBy: string;
  markedAt: string;
  note?: string;
  compensatedBy?: string;
}

export interface DiscountLine {
  id: string;
  label: string;
  type?: 'sibling' | 'scholarship' | 'waiver' | 'manual';
  amount: number;
  reason?: string;
}

export interface DiscountRecord {
  id: string;
  centerId: string;
  branchId?: string;
  studentId: string;
  invoiceId?: string;
  title: string;
  type: 'fixed' | 'percent';
  category?: 'sibling' | 'scholarship' | 'waiver' | 'manual';
  value: number;
  amount: number;
  reason?: string;
  createdBy: string;
  createdAt: string;
}

export interface Invoice {
  id: string;
  centerId: string;
  branchId?: string;
  number: string;
  invoiceNumber: string;
  studentId: string;
  groupId: string;
  month: string;
  monthKey?: string;
  batchId?: string;
  baseAmount: number;
  discountLines: DiscountLine[];
  netAmount: number;
  isScholarshipFree?: boolean;
  dueDate: string;
  daysOverdue: number;
  total: number;
  paid: number;
  status: PaymentStatus;
  lastReminderDate?: string;
  createdAt: string;
}

export interface PaymentMethodType {
  id: 'cash' | 'instapay' | 'wallet' | 'bank';
  label: string;
}

export interface PaymentRecord {
  id: string;
  centerId: string;
  branchId?: string;
  receiptNumber: string;
  invoiceId: string;
  studentId: string;
  groupId: string;
  amount: number;
  remainingAfter: number;
  method: 'نقدي' | 'إنستاباي' | 'محفظة' | 'تحويل بنكي';
  date: string;
  recordedBy: string;
  note?: string;
}

export type ExpenseCategory = 'إيجار' | 'كهرباء' | 'رواتب' | 'مستلزمات' | 'أخرى';

export interface Expense {
  id: string;
  centerId: string;
  branchId?: string;
  date: string;
  category: ExpenseCategory;
  description: string;
  amount: number;
  addedBy: string;
  attachmentName?: string;
}

export interface SettlementManualLine {
  id: string;
  type: 'advance' | 'deduction' | 'bonus';
  amount: number;
  reason: string;
}

export interface SettlementRecord {
  id: string;
  centerId: string;
  branchId?: string;
  teacherId: string;
  month: string;
  monthKey?: string;
  basis?: 'cash' | 'invoiced';
  collectedByGroup?: { groupId: string; groupName: string; collected: number }[];
  grossRevenue: number;
  centerDeduction?: number;
  teacherShare: number;
  centerShare: number;
  manualLines?: SettlementManualLine[];
  carriedForwardIn?: number;
  carriedForwardOut?: number;
  netPayable?: number;
  amountPaid: number;
  paymentMethod?: PaymentRecord['method'];
  status: 'pending' | 'settled';
  settledAt?: string;
  settledBy?: string;
  note?: string;
}

export interface OutboxMessage {
  id: string;
  centerId: string;
  branchId?: string;
  studentId?: string;
  recipientName: string;
  recipientPhone: string;
  channel: 'whatsapp';
  templateId?: string;
  body: string;
  status: 'ready' | 'sent' | 'failed';
  deliveryStatus?: 'ready' | 'sent' | 'delivered' | 'read' | 'failed';
  providerMessageId?: string;
  mode?: 'template' | 'text' | 'wa_me';
  errorCode?: string;
  errorAr?: string;
  createdAt: string;
  sentAt?: string;
}

export type AssessmentType = 'امتحان' | 'كويز' | 'واجب';

export interface AssessmentGrade {
  studentId: string;
  score: number | null;
  absent: boolean;
}

export interface Assessment {
  id: string;
  centerId: string;
  branchId?: string;
  title: string;
  type: AssessmentType;
  groupId: string;
  date: string;
  maxScore: number;
  status: 'graded' | 'in_progress' | 'draft';
  grades: AssessmentGrade[];
}

export interface ActivityLogEntry {
  id: string;
  centerId: string;
  branchId?: string;
  actorId: string;
  actorName: string;
  actorRole: UserRole | string;
  action: string;
  resource: string;
  resourceId?: string;
  summary: string;
  before?: unknown;
  after?: unknown;
  timestamp: string;
}

export interface ConsentRecord {
  id: string;
  centerId: string;
  branchId?: string;
  studentId: string;
  parentPhone: string;
  type: 'biometric_face' | 'messaging';
  granted: boolean;
  grantedAt: string;
  revokedAt?: string;
  capturedBy: string;
}

export interface FaceTemplateRecord {
  id: string;
  centerId: string;
  branchId?: string;
  studentId: string;
  descriptorHash: string;
  enrolledAt: string;
  enrolledBy: string;
  status: 'active' | 'deleted';
}

export interface AppNotification {
  id: string;
  centerId?: string;
  category: 'attendance' | 'payments' | 'system';
  title: string;
  body: string;
  relativeTime: string;
  isToday: boolean;
  read: boolean;
  targetScreen: ScreenId;
  targetStudentId?: string;
}

export interface MessageTemplate {
  id: 'absence' | 'late_payment' | 'session_reminder';
  title: string;
  body: string;
}

export interface SystemUser {
  id: string;
  centerId: string;
  branchId?: string;
  name: string;
  email: string;
  phone: string;
  role: UserRole;
  status: 'active' | 'invited' | 'disabled';
  teacherId?: string;
  studentId?: string;
  guardianId?: string;
  invitationCode?: string;
  // PROTOTYPE-ONLY: hashed with Web Crypto SHA-256 + per-user salt
  passwordHash: string;
  salt: string;
  failedAttempts: number;
  lockedUntil?: number;
}

export interface AuthSession {
  userId: string;
  centerId: string;
  branchId?: string;
  role: UserRole;
  name: string;
  teacherId?: string;
  parentPhone?: string;
  guardianId?: string;
  studentId?: string;
  studentSessionId?: string;
  issuedAt: number;
  expiresAt: number;
}

export interface DiscountPolicySettings {
  siblingEnabled: boolean;
  secondChildPercent: number;
  thirdPlusChildPercent: number;
}

export interface ReceiptFormatSettings {
  headerNote: string;
  footerNote: string;
  defaultFormat: 'a5' | 'thermal80';
}

export interface CenterSettings {
  activeBranchId?: string;
  name: string;
  governorate: string;
  city: string;
  address: string;
  phone: string;
  stages: string[];
  currentPlanId: 'basic' | 'pro' | 'enterprise' | (string & {});
  billingBanner: 'none' | 'payment_failed' | 'grace_period' | 'read_only';
  reportsLockedDemo: boolean;
  discountPolicy?: DiscountPolicySettings;
  settlementBasis?: 'cash' | 'invoiced';
  defaultStudentMonthlyFee?: number;
  receiptSettings?: ReceiptFormatSettings;
  biometricFaceEnabled?: boolean;
  studentPortalEnabled?: boolean;
  studentMaxDevices?: number;
  studentSessionDays?: number;
  integrations?: Record<IntegrationKey, IntegrationConfig>;
  planFeatureOverrides?: Record<string, Record<string, boolean>>;
  autoReminderRule?: AutoReminderRule;
}

export interface AutoReminderRule {
  enabled: boolean;
  daysOverdueThreshold: number;
  includePendingDueSoon: boolean;
  channel: 'cloud_api' | 'outbox_only';
  lastRunAt?: string;
}

export interface StudentPortalAccount {
  id: string;
  centerId: string;
  studentId: string;
  status: 'active' | 'suspended';
  // PROTOTYPE-ONLY: Salted SHA-256 hash; plain access code is never persisted
  accessCodeHash: string;
  accessCodeSalt: string;
  codeLastUpdatedAt: string;
  hasPinSet: boolean;
  pinHash?: string;
  pinSalt?: string;
  lastLoginAt?: string;
  failedAttempts: number;
  lockedUntil?: number;
  createdAt: string;
}

export interface StudentDeviceSession {
  id: string;
  centerId: string;
  studentId: string;
  accountId: string;
  deviceId: string;
  deviceLabel: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: number;
  revokedAt?: string;
}

export interface StudentDeviceLockout {
  deviceId: string;
  failedAttempts: number;
  lockedUntil?: number;
}

export type IntegrationKey = 'payments' | 'whatsapp' | 'push' | 'ai' | 'storage';
export type IntegrationMode = 'mock' | 'production';
export type IntegrationHealthStatus = 'healthy' | 'degraded' | 'offline' | 'untested' | 'unconfigured';

/**
 * Non-secret integration configuration persisted per center.
 * Credentials/API keys/webhook secrets are NEVER stored in this object or browser storage.
 */
export interface IntegrationConfig {
  key: IntegrationKey;
  label: string;
  providerName?: string;
  enabled: boolean;
  mode: IntegrationMode;
  healthStatus: IntegrationHealthStatus;
  lastTestedAt?: string;
  lastMessage?: string;
}

export type WebhookProviderKey = 'paymob' | 'whatsapp';
export type WebhookEventStatus =
  | 'processed'
  | 'duplicate'
  | 'rejected_signature'
  | 'rejected_replay'
  | 'failed';

export interface WebhookEventRecord {
  id: string;
  centerId: string;
  eventId: string;
  provider: WebhookProviderKey;
  eventType: string;
  signatureValid: boolean;
  status: WebhookEventStatus;
  timestamp: string;
  receivedAt: string;
  processedAt?: string;
  summary: string;
  payloadPreview?: string;
  errorMessage?: string;
}

export interface ScheduledJobRunRecord {
  id: string;
  centerId: string;
  jobName: string;
  label: string;
  scheduleLabel: string;
  intervalMs: number;
  enabled: boolean;
  lastRunAt?: string;
  nextRunAt: string;
  lastStatus?: 'success' | 'failed' | 'skipped';
  lastSummary?: string;
  runCount: number;
}

export interface FileAssetRecord {
  id: string;
  centerId: string;
  branchId?: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  extension: string;
  category: 'assignment' | 'receipt' | 'report' | 'other';
  objectRef: string;
  uploadedAt: string;
  uploadedBy: string;
}

export interface LessonItem {
  id: string;
  centerId: string;
  branchId?: string;
  title: string;
  groupId: string;
  teacherId: string;
  description: string;
  videoUrl?: string;
  liveUrl?: string;
  liveScheduleLabel?: string;
  attachmentName?: string;
  durationMinutes?: number;
  published: boolean;
  watchedByStudentIds?: string[];
  createdAt: string;
}

export interface OnlineExamQuestion {
  id: string;
  prompt: string;
  type: 'mcq' | 'tf';
  options: string[];
  correctIndex: number;
  points: number;
}

export interface OnlineExam {
  id: string;
  centerId: string;
  branchId?: string;
  title: string;
  groupId: string;
  teacherId: string;
  durationMinutes: number;
  passingScore: number;
  published: boolean;
  questions: OnlineExamQuestion[];
  createdAt: string;
}

export interface OnlineExamAttempt {
  id: string;
  centerId: string;
  branchId?: string;
  examId: string;
  studentId: string;
  answers: number[];
  score: number;
  maxScore: number;
  passed: boolean;
  submittedAt: string;
}

export interface Assignment {
  id: string;
  centerId: string;
  branchId?: string;
  title: string;
  description: string;
  groupId: string;
  teacherId: string;
  dueDate: string;
  maxScore: number;
  status: 'open' | 'closed';
  createdAt: string;
}

export interface AssignmentSubmission {
  id: string;
  centerId: string;
  branchId?: string;
  assignmentId: string;
  studentId: string;
  answerText: string;
  attachmentName?: string;
  submittedAt: string;
  score?: number;
  feedback?: string;
  status: 'submitted' | 'graded';
}

export interface CashRegisterShift {
  id: string;
  centerId: string;
  branchId?: string;
  status: 'open' | 'closed';
  openedAt: string;
  openedBy: string;
  openingBalance: number;
  closedAt?: string;
  closedBy?: string;
  cashCollected: number;
  instapayCollected: number;
  walletCollected: number;
  bankCollected: number;
  expensesTotal: number;
  settlementsPaidTotal: number;
  expectedCashInDrawer: number;
  actualCountedCash?: number;
  variance?: number;
  note?: string;
}

export interface InventoryItem {
  id: string;
  centerId: string;
  branchId?: string;
  name: string;
  category: 'مذكرة' | 'كتاب' | 'أدوات' | 'أخرى';
  stage: string;
  subject: string;
  groupId?: string;
  unitPrice: number;
  costPrice: number;
  stockQty: number;
  minStockAlert: number;
  createdAt: string;
}

export interface InventoryTransaction {
  id: string;
  centerId: string;
  branchId?: string;
  itemId: string;
  itemName: string;
  type: 'restock' | 'sale' | 'issue' | 'adjustment';
  qty: number;
  unitPrice: number;
  totalAmount: number;
  studentId?: string;
  studentName?: string;
  paymentMethod?: PaymentRecord['method'];
  handledBy: string;
  date: string;
  note?: string;
  createdAt: string;
}

export type RegistrationLeadStatus = 'new' | 'contacted' | 'trial' | 'converted' | 'archived';

export interface RegistrationLead {
  id: string;
  centerId: string;
  branchId?: string;
  ticketCode: string;
  studentName: string;
  stage: string;
  phone: string;
  parentName: string;
  parentPhone: string;
  preferredSubject: string;
  preferredGroupId?: string;
  source: 'online_form' | 'walk_in' | 'whatsapp';
  status: RegistrationLeadStatus;
  notes: string;
  convertedStudentId?: string;
  createdAt: string;
}

export interface StaffAttendanceRecord {
  id: string;
  centerId: string;
  branchId?: string;
  userId: string;
  staffName: string;
  role: string;
  date: string;
  checkInTime?: string;
  checkOutTime?: string;
  status: 'present' | 'late' | 'absent' | 'leave';
  note?: string;
  recordedBy: string;
}

export interface StaffPayrollRecord {
  id: string;
  centerId: string;
  branchId?: string;
  userId: string;
  staffName: string;
  role: string;
  monthKey: string;
  monthLabel: string;
  baseSalary: number;
  bonuses: number;
  deductions: number;
  advances: number;
  netSalary: number;
  status: 'pending' | 'paid';
  paidAt?: string;
  paymentMethod?: PaymentRecord['method'];
  paidBy?: string;
  note?: string;
}

export interface InstallmentItem {
  id: string;
  index: number;
  dueDate: string;
  amount: number;
  paidAmount: number;
  status: 'pending' | 'partial' | 'paid' | 'overdue';
  paidAt?: string;
  receiptNumber?: string;
}

export interface InstallmentPlan {
  id: string;
  centerId: string;
  branchId?: string;
  studentId: string;
  invoiceId?: string;
  title: string;
  totalAmount: number;
  downPayment: number;
  installments: InstallmentItem[];
  createdBy: string;
  createdAt: string;
}

export interface GamificationPointEntry {
  id: string;
  centerId: string;
  branchId?: string;
  studentId: string;
  points: number;
  category: 'attendance' | 'exam' | 'assignment' | 'behavior' | 'bonus' | 'redeem';
  reason: string;
  awardedBy: string;
  createdAt: string;
}

export type PlatformLanguageCode = 'ar' | 'en';

export interface SaasPlanFeatureLine {
  text: string;
  soon?: boolean;
  included: boolean;
}

export interface SaasPlanConfig {
  id: 'basic' | 'pro' | 'enterprise' | (string & {});
  name: string;
  subtitle: string;
  monthlyPrice: number;
  annualMonthsCharged?: number;
  maxStudents: number;
  maxUsers: number;
  maxGroups: number;
  popular?: boolean;
  active: boolean;
  featureFlags: Record<string, boolean | number>;
  features: SaasPlanFeatureLine[];
}

export type SaasSubscriptionStatus =
  | 'trial'
  | 'active'
  | 'grace_period'
  | 'overdue'
  | 'suspended'
  | 'cancelled';

export interface SaasSubscriptionRecord {
  id: string;
  centerId: string;
  centerName: string;
  planId: string;
  planName: string;
  status: SaasSubscriptionStatus;
  billingCycle: 'monthly' | 'annual';
  monthlyAmount: number;
  trialStartedAt?: string;
  trialEndsAt?: string;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  nextBillingDate: string;
  autoRenew: boolean;
  overdueAmount: number;
  notes?: string;
  updatedAt: string;
}

export type SaasPaymentMethod =
  | 'تحويل بنكي'
  | 'إنستاباي'
  | 'فودافون كاش'
  | 'بطاقة بنكية'
  | 'نقدي';

export interface SaasPaymentRecord {
  id: string;
  centerId: string;
  centerName: string;
  subscriptionId: string;
  receiptNo: string;
  planId: string;
  planName: string;
  billingCycle: 'monthly' | 'annual';
  amount: number;
  method: SaasPaymentMethod;
  status: 'paid' | 'pending' | 'failed' | 'refunded';
  paidAt: string;
  periodLabel: string;
  recordedBy: string;
  notes?: string;
}

export interface PlatformSettings {
  productName: string;
  productTagline: string;
  defaultLanguage: PlatformLanguageCode;
  enabledLanguages: PlatformLanguageCode[];
  currencyCode: 'EGP' | 'SAR' | 'USD';
  currencySymbol: string;
  defaultTrialDays: number;
  gracePeriodDays: number;
  allowSelfOnboarding: boolean;
  supportEmail: string;
  supportPhone: string;
  maintenanceMode: boolean;
}


