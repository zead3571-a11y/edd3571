import QRCode from 'qrcode';
import { Student } from '../../types/eduflow';

const QR_TOKEN_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function generateUniqueQrToken(): string {
  const bytes = new Uint8Array(8);
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let raw = '';
  for (let i = 0; i < bytes.length; i += 1) {
    raw += QR_TOKEN_ALPHABET[bytes[i] % QR_TOKEN_ALPHABET.length];
  }
  return `QR-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

export function encodeStudentQrPayload(
  student: Pick<Student, 'id' | 'code' | 'qrToken'>
): string {
  if (student.qrToken) {
    return `EDUFLOW:STUDENT:${student.id}:${student.code}:${student.qrToken}`;
  }
  return `EDUFLOW:STUDENT:${student.id}:${student.code}`;
}

export function parseStudentQrPayload(
  rawInput: string,
  students: Student[]
): Student | undefined {
  const cleaned = rawInput.trim();
  if (!cleaned) return undefined;

  if (cleaned.toUpperCase().startsWith('EDUFLOW:STUDENT:')) {
    const parts = cleaned.split(':');
    const idPart = parts[2];
    const codePart = parts[3];
    const tokenPart = parts[4];
    const matched = students.find(
      (s) => s.id === idPart || s.code.toUpperCase() === codePart?.toUpperCase()
    );
    if (matched) {
      if (matched.qrToken) {
        return tokenPart && tokenPart.toUpperCase() === matched.qrToken.toUpperCase()
          ? matched
          : undefined;
      }
      return matched;
    }
  }

  const upper = cleaned.toUpperCase();
  return students.find(
    (s) =>
      s.code.toUpperCase() === upper ||
      s.id.toUpperCase() === upper ||
      (s.qrToken && s.qrToken.toUpperCase() === upper) ||
      s.parentPhone === cleaned
  );
}

export async function generateQrDataUrl(payload: string): Promise<string> {
  return QRCode.toDataURL(payload, {
    width: 240,
    margin: 1,
    color: {
      dark: '#0F2A4A',
      light: '#FFFFFF',
    },
  });
}
