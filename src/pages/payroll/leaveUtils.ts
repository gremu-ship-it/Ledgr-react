import { operatorMessage } from '@/dal/errors/RepositoryError';

export function countBusinessDays(startDate: string, endDate: string): number {
  if (!isDateOnly(startDate) || !isDateOnly(endDate) || endDate < startDate) return 0;
  const [startYear, startMonth, startDay] = startDate.split('-').map(Number);
  const [endYear, endMonth, endDay] = endDate.split('-').map(Number);
  const cursor = new Date(Date.UTC(startYear, startMonth - 1, startDay));
  const end = Date.UTC(endYear, endMonth - 1, endDay);
  let count = 0;
  while (cursor.getTime() <= end) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) count += 1;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return count;
}

export type LeaveErrorOperation = 'request' | 'accrual';
export type LeaveErrorTranslation = { key: string; values?: Record<string, string> };

const LEAVE_ERROR_KEYS: Record<LeaveErrorOperation, { refused: string; unexpected: string }> = {
  request: { refused: 'payroll.leaveRequestRefused', unexpected: 'payroll.leaveRequestFailedWithReference' },
  accrual: { refused: 'payroll.leaveAccrualRefused', unexpected: 'payroll.leaveAccrualFailedWithReference' },
};

/** Preserve established leave validation copy while showing safe server refusals. */
export function leaveErrorTranslation(error: unknown, operation: LeaveErrorOperation): LeaveErrorTranslation {
  const detail = error && typeof error === 'object' ? error as { message?: unknown } : {};
  const message = error instanceof Error ? error.message : String(detail.message ?? error ?? '');
  if (operation === 'request') {
    if (/insufficient leave balance/i.test(message)) return { key: 'payroll.insufficientBalance' };
    if (/End date must be on or after start date|Total days must be positive/i.test(message)) {
      return { key: 'payroll.invalidLeaveDates' };
    }
  }

  const shown = operatorMessage(error);
  const keys = LEAVE_ERROR_KEYS[operation];
  if (shown.kind === 'refusal') return { key: keys.refused, values: { reason: shown.message } };
  return { key: keys.unexpected, values: { reference: shown.reference } };
}

function isDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}
