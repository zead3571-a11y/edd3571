import React from 'react';
import { QrCode } from 'lucide-react';
import { CenterSettings, Group, Student } from '../../types/eduflow';
import { formatDateDDMMYYYY } from '../../utils/eduflowLogic';
import { InitialAvatar } from '../ui/Primitives';

export type StudentCardFormat = 'compact' | 'a6';

interface PrintableStudentCardProps {
  student: Student;
  centerSettings: CenterSettings;
  groups: Group[];
  qrDataUrl: string;
  format?: StudentCardFormat;
}

export const PrintableStudentCard: React.FC<PrintableStudentCardProps> = ({
  student,
  centerSettings,
  groups,
  qrDataUrl,
  format = 'compact',
}) => {
  const issuedLabel = student.qrGeneratedAt
    ? formatDateDDMMYYYY(new Date(student.qrGeneratedAt))
    : formatDateDDMMYYYY(new Date());

  const groupsLabel =
    groups
      .slice(0, 3)
      .map((g) => g.subject || g.name)
      .join(' · ') || 'غير مسجل بمجموعة';

  return (
    <article
      id="printable-student-card"
      dir="rtl"
      aria-label={`بطاقة الطالب القابلة للطباعة — ${student.name}`}
      className={`mx-auto rounded-[12px] border border-[#CBD5E1] bg-white overflow-hidden text-right ${
        format === 'a6' ? 'card-a6 max-w-[400px]' : 'max-w-[340px]'
      }`}
    >
      {/* Institutional Navy Header Band */}
      <div className="bg-[#0F2A4A] text-white px-4 py-3 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] font-bold text-[#5EEAD4] truncate">
            {centerSettings.name}
          </p>
          <h4 className="text-sm font-bold text-white leading-snug">
            بطاقة هوية وحضور الطالب
          </h4>
        </div>
        <div className="text-left shrink-0 leading-tight">
          <span className="text-[10px] text-slate-300 block">كود الطالب</span>
          <span
            dir="ltr"
            className="text-xs font-extrabold text-white tabular-nums tracking-wide"
          >
            {student.code}
          </span>
        </div>
      </div>

      {/* Identity + QR Body */}
      <div className="p-4 space-y-3.5">
        <div className="flex items-center gap-3 pb-3 border-b border-[#E2E8F0]">
          <InitialAvatar name={student.name} size="md" tint="#0F766E" />
          <div className="min-w-0 flex-1">
            <h5 className="text-base font-bold text-[#0F2A4A] truncate">
              {student.name}
            </h5>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#5B6B80] mt-0.5">
              <span>{student.stage}</span>
              <span aria-hidden="true">·</span>
              <span
                className={
                  student.status === 'active'
                    ? 'font-bold text-[#065F46]'
                    : 'font-bold text-[#991B1B]'
                }
              >
                {student.status === 'active' ? 'قيد نشط' : 'موقوف'}
              </span>
            </div>
          </div>
        </div>

        {/* QR Centerpiece */}
        <div className="flex flex-col items-center justify-center py-1 space-y-1.5">
          {qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt={`رمز QR للطالب ${student.name}`}
              className={`${
                format === 'a6' ? 'w-44 h-44' : 'w-36 h-36'
              } border border-[#E2E8F0] rounded-[10px] p-2 bg-white`}
            />
          ) : (
            <div
              className={`${
                format === 'a6' ? 'w-44 h-44' : 'w-36 h-36'
              } rounded-[10px] border border-[#E2E8F0] bg-[#F4F7FA] flex flex-col items-center justify-center gap-1.5 text-xs text-[#5B6B80]`}
            >
              <QrCode className="w-6 h-6 text-[#0F2A4A]/50" />
              <span>جاري تجهيز رمز QR...</span>
            </div>
          )}
          <p className="text-[11px] text-[#5B6B80] tabular-nums" dir="ltr">
            {student.qrToken || student.code}
          </p>
        </div>

        {/* Clean Hairline Details Grid */}
        <dl className="border-t border-[#E2E8F0] pt-3 space-y-1.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <dt className="text-[#5B6B80] shrink-0">المجموعات:</dt>
            <dd className="font-semibold text-[#1E293B] truncate text-left">
              {groupsLabel}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-[#5B6B80] shrink-0">هاتف ولي الأمر:</dt>
            <dd className="font-bold text-[#0F2A4A] tabular-nums" dir="ltr">
              {student.parentPhone || 'غير مسجل'}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-[#5B6B80] shrink-0">تاريخ الإصدار:</dt>
            <dd className="font-medium text-[#1E293B] tabular-nums">{issuedLabel}</dd>
          </div>
        </dl>
      </div>

      {/* Print Footer Strip */}
      <div className="px-4 py-2 bg-[#F4F7FA] border-t border-[#E2E8F0] flex items-center justify-between gap-2 text-[10px] text-[#5B6B80]">
        <span>امسح الرمز عند دخول القاعة لتسجيل الحضور</span>
        {centerSettings.phone && (
          <span className="font-bold text-[#0F2A4A] tabular-nums" dir="ltr">
            {centerSettings.phone}
          </span>
        )}
      </div>
    </article>
  );
};
